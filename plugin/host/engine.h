// The host's tracks and their mix (docs/host-design.md): per part, Suonatore playing it — and, when the part has
// an instrument, that instrument fed with Suonatore's MIDI. The tracks change on the main thread; the device's
// thread renders them, and only swaps under a lock it never waits for.
#pragma once

#include <array>
#include <atomic>
#include <cmath>
#include <cstdint>
#include <utility>
#include <memory>
#include <mutex>
#include <string>
#include <vector>

#include "capture.h"
#include "plug.h"
#include "transport.h"

namespace suonatore::host {

/** Suonatore's own sound, on or off (plugin.h). */
constexpr Steinberg::Vst::ParamID SuonatoreSoundParam = 0;

struct Track
{
	std::string part;
	bool muted = false;
	// The part's own channel (0–15): its notes go to the instrument's first channel; a note an expression map moved to another
	// channel keeps that one (docs/expression-design.md §5.6).
	int channel = 0;
	// Semitones each key is moved by on its way to the instrument (octaves: owner's request 2026-12-13 — a sound mapped at a
	// bass's written pitch sounds an octave low, pitch.h). Its notes and the audition's; a key moved past 0–127 not struck.
	int shift = 0;
	// Its strip, as the score's mix has its line (owner's request 2026-12-01): the fader and the place as the two
	// channels' gains — the place a balance, as Lily#'s mixCore has it (a line is stereo).
	float gainL = 1, gainR = 1;
	std::unique_ptr<Plug> suonatore;
	std::unique_ptr<Plug> instrument;
	std::array<uint16_t, 128> sounding {};   // the instrument's notes on, a bit for each channel (let go at a stop, a hand-over)
	uint16_t channelsUsed = 0;               // the channels it was given notes on
	std::atomic<float> peak {0};         // the loudest sample since it was last asked (`level`)
	// What is heard as its sound is chosen (`audition`): notes at their times — a chord, a strum, a bass's strings one by
	// one, a drum groove (owner's request 2026-12-01: what suits the instrument). Set under the engine's lock (the device's
	// thread holds it while it renders); played from the block after, into the instrument.
	struct AuditionNote { int key = 60; double atMs = 0, lenMs = 600; };
	std::vector<AuditionNote> audition;
	bool auditionNew = false;
	double auditionPos = 0;           // samples into the plan
	// Played once the instrument answers (engine.cpp, 2026-12-02): its first notes struck (probeVelocity) with the part's
	// output shut; answered within ProbeAnswerS — its output above −80 dB and twice the block before's, or twice what rang
	// before the first strike — it is ready; else let go, and struck again ProbeAgainS later; after ProbeGiveUpS, played as it
	// is (HALion given a sound while open took over 6 s to sound it, 2026-12-01).
	// Struck as loud as the plan's notes (they are not heard): a soft note answered by a sound's soft layer was taken as the
	// sound ready while its loud one was still loading — HALion Sonic's YAMAHA S90ES Piano, loaded after Xtraction, then played
	// near silent (owner's report 2026-12-02, Lab drive-lead.ps1: 0.00–0.03, alone 0.46). It took over 1.5 s to load there.
	// A drum's softly (the audition's `probe`, VS Code's choice): a drum rings on through its note's end, and a loud unheard hit
	// was heard on top of the first beat once the output opened (Latin House Kit's first beat 3.05, its later ones 0.76).
	float probeVelocity = 0.75f;
	static constexpr double ProbeAnswerS = 0.02;
	static constexpr double ProbeAgainS = 0.04;
	static constexpr double ProbeGiveUpS = 5.0;
	// (−80 dB: Groove Agent SE's Latin House Kit "answered" below −86 dB, its drums not yet loaded, and its first beat was lost)
	static constexpr float AuditionSilence = 1e-4f;
	static constexpr float AuditionRise = 2.0f;
	// …and the plan's first notes heard all the same: its output, before the next notes are struck, above twice what sounded
	// before the unheard notes (one drum answering is not the kit ready — Lab 2026-12-02: Grooving Future Kit 01 answered, and
	// its first beat was silent); else listened for again and played again, this many times at most.
	// Not judged while the sound before still rings above −60 dB (owner's report 2026-12-02: sounds stepped through quickly
	// were heard ta-ta-ta-ta-taa — a new sound as loud as the old one's ringing was taken as silent, and played again; Lab
	// drive-lead.ps1 -Gap 700, HALion Sonic: 7 of 24 played twice).
	static constexpr float AuditionQuiet = 1e-3f;
	static constexpr int AuditionTries = 4;
	static constexpr double AuditionJudgeS = 0.25;
	bool auditionHeard = false;
	int auditionTries = 0;
	// …and not cut by the instrument as it plays them (owner's report 2026-12-03: 60s Drawbars Organ stepped to 80s Piano Layer,
	// the new sound heard a moment and gone). HALion Sonic answers a sound given it while it is still reading the sound's
	// samples, and stops what it plays once it has read them — Lab flip.ps1, the sounds held 1.2 s: [GM 003] Electric Grand
	// Piano 0.76 to 0.005 within 120 ms and silent on; 60s Drawbars Organ 0.10, then 0.016, then 0.001; held as they ought to,
	// the same sounds fall at most 10 dB in their first 400 ms. A plan that holds its notes (`steady`: VS Code's choice — not a
	// drum groove, nor a struck bar that rings out at once) whose first notes fall CollapseDrop below their loudest within
	// CollapseS while still held is let go and played again from its unheard notes, so many times at most.
	bool steady = false;
	float planMax = 0;     // the loudest block of the plan played since its top
	int auditionCollapses = 0;
	static constexpr float CollapseDrop = 30.f;   // (−30 dB)
	static constexpr double CollapseS = 0.4;
	static constexpr int AuditionCollapses = 2;
	float quietPeak = 0;                   // the instrument's loudest sample before the first unheard notes
	bool auditionReady = false;
	bool probeOn = false, letGoNext = false;
	double probeAge = 0, probeWait = 0, probeSpent = 0;   // (samples)
	float lastPeak = 0;                    // the instrument's loudest sample in the block before
	std::array<bool, 128> auditionOn {};   // its notes sounding
	// A muted track (a part not in the score — `score { staff vn }` with `part kit` beside it) is heard while its audition
	// plays and this long after, its last notes ringing out (owner's report 2026-12-01: Groove Agent SE on such a kit part
	// was never heard as its sound was chosen); not while the score plays.
	static constexpr double AuditionRingS = 1.5;
	double auditionRing = 0;   // samples left to hear it through a mute
	// An instrument given the part while the score plays (Lily#'s question 7, 2026-12-02 — each part to its VST3 sound as it is
	// ready, the rest on Suonatore's sound font meanwhile): handed over, not swapped. It is fed the part's notes from then on, its
	// output unheard, while Suonatore's sound font goes on sounding the part; once its output rises above AuditionSilence (a
	// sound just loaded sounds nothing at first — HALion's 0.4–0.5 s, a kit's drums one by one), or after HandGiveUpS of playing,
	// or the score stopped, the part is heard from it and the sound font turned off — from that block on, so a note it was given
	// goes on in it, and one struck before it came is not heard to its end (the owner's choice for now: not struck again).
	// Handed over: the notes it was fed while unheard let go in it (they ring on in the sound font, turned off and drained by
	// Suonatore — plugin.cpp), and from then on the part heard from both: the instrument, and the sound font's last notes.
	// The HandGiveUpS are counted only while the sound font sounds the part — notes the instrument could have answered (owner's
	// report 2026-12-04, Lily#'s Lab sessions/p1432/vst-handover: Play pressed as HALion Sonic loaded, two bars' rests counted
	// too, the sound font turned off a second before HALion sounded — the guitar silent from 6.4 s to 8.5 s).
	bool handing = false, handedOffs = false;
	double handSpent = 0;   // samples the sound font sounded the part while handing
	static constexpr double HandGiveUpS = 5.0;
	// The controllers Suonatore last handed the instrument, channel by channel (-1: none) — sent again to a sound just given the
	// part, block by block for CcsAgainS (`ccsAgainS`, set by assign). A sound read anew sets its controllers back (owner's report
	// 2026-12-03: the chords stepped to [GM 030] Overdrive Guitar as a loop played sounded at CC11 127 to the loop's end, then at
	// the expression map's 63 — 12 dB quieter and duller — from the loop's turn on, where Suonatore sends the standing values
	// again; Lab loop.ps1). Not once: HALion Sonic sets them back again when it has read the sound's samples, later and at no
	// time it tells (sent at once, 63 was gone by the next chord 0.3 s on).
	std::array<int16_t, 16 * 128> ccLast = [] { std::array<int16_t, 16 * 128> a {}; a.fill (-1); return a; } ();
	double ccsAgainS = 0;
	static constexpr double CcsAgainS = 5.0;
	// A trace (`trace`, for the tests): the loudest sample of each block it sounds, for so many blocks; and the blocks at
	// which the audition's notes began.
	std::vector<float> trace;
	std::vector<double> traceWall;   // when each block was rendered (ms on the steady clock): a stall shows as a gap
	size_t traceLeft = 0;
	std::vector<std::pair<size_t, int>> traceOns;   // (the block's index in the trace, the key)
	// What Suonatore handed the instrument while traced (E4 of docs/expression-design.md): the block, the sample, the kind (0 off,
	// 1 on, 2 a controller — 130 a program change), the channel, data1, data2 (a note's velocity 0–127).
	struct TraceEvent { size_t block; int offset, kind, channel, data1, data2; };
	std::vector<TraceEvent> traceEvents;
	// What the audition decided while traced (the blocks it is shut not in the trace): the trace's length then, what (0 the
	// notes struck, 1 answered, 2 no answer, 3 given up, 4 the first beat not heard, 5 not judged: the sound before rang, 6 cut as it was held),
	// the instrument's loudest sample in the block, and in the block before.
	struct TraceStep { size_t block; int what; float peak, before; };
	std::vector<TraceStep> traceSteps;
	// Its stem, as it is rendered (`render`, an `--offline` host: Lily#'s renderStems with the parts' VST3 sounds — owner's
	// request 2026-12-13): its own sound, block by block — the strip's gains, its mute, the score's line and the limiter not on
	// it (Lily#'s answer: a part's stem is as its synth plays it; the user's mixer mixes them).
	suonatore::WavWriter* stem = nullptr;
	std::vector<float> stemChunk;
};

class Engine
{
public:
	static constexpr int Block = 256;

	Transport transport;

	void setRate (double r) { rate = r; }
	double sampleRate () const { return rate; }

	/** The tracks as they now are; the old ones handed back to be torn down off the device's thread. */
	std::vector<std::unique_ptr<Track>> swap (std::vector<std::unique_ptr<Track>> next);
	/** Something done to the tracks while the device's thread is held off (short: no loading inside). */
	template <typename F>
	void with (F f)
	{
		std::lock_guard<std::mutex> g (lock);
		f (tracks);
	}

	/** The device's block: interleaved stereo. */
	void render (float* out, int frames);

	/** A strip's two gains: `db` its fader, `pan` its place (−1 left … 1 right) as a balance (Lily#'s mixCore.ts). */
	static std::pair<float, float> stripGains (double db, double pan)
	{
		const double g = std::pow (10.0, db / 20.0);
		pan = pan < -1 ? -1 : pan > 1 ? 1 : pan;
		return {static_cast<float> (g * (pan > 0 ? 1 - pan : 1)), static_cast<float> (g * (pan < 0 ? 1 + pan : 1))};
	}
	/** The score's line, over every track (`score volume -2dB`). */
	void setMaster (double db, double pan)
	{
		auto [l, r] = stripGains (db, pan);
		masterL.store (l);
		masterR.store (r);
	}

	/** The loudest sample of the mix since it was last asked, and how many blocks the tracks were held off. */
	float takePeak () { return peak.exchange (0); }
	int heldOff () const { return skipped.load (); }

	/** Every note let go in every instrument at the next block — a stop, a pause, a play from a place (Lily#'s request 9,
	 *  2026-12-02: after Stop, a VST3 sound rang on for ever). Suonatore lets its own notes go itself (Player::silence). */
	void letGoAll () { letGo.store (true); }

	/** The mix recorded from a quarter to a quarter as it plays (owner's report 2026-12-03: Lily#'s MP4 had no VST3 sound —
	 *  the host gave Lily# no `capture`, and the MP4 was the sound font's). Suonatore Capture's own (capture.h): a stop or a
	 *  jump before the end fails it; the main thread drains it into the WAV (`record`, `recordState`). */
	suonatore::Recorder recorder;

private:
	void renderBlock (float* out, int frames);
	void recordBlock (const BlockTime& t, const float* out, int n);

	std::mutex lock;
	std::vector<std::unique_ptr<Track>> tracks;
	double rate = 48000;
	std::atomic<float> peak {0};
	std::atomic<int> skipped {0};
	std::atomic<bool> letGo {false};
	bool wasPlaying = false;   // (the device's thread's: the block before played)
	std::atomic<float> masterL {1}, masterR {1};
	// The mix kept under the device's full scale, as Lily#'s preview keeps its own (audioPlayer.ts: a limiter at -1 dB): the
	// voices play at Lily#'s level (sound.h VoiceGain), and a loud passage went over 0 dBFS (Zunda-to-Metan's Final at fff,
	// +2.5 dBFS). No look-ahead: a sample over LimitAt takes the gain down at once, which comes back up over LimitReleaseS.
	static constexpr float LimitAt = 0.89125094f;   // (-1 dBFS)
	static constexpr double LimitReleaseS = 0.1;
	float limitGain = 1;   // (the device's thread's)
};

} // namespace suonatore::host
