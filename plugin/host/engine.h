// The host's tracks and their mix (docs/host-design.md): per part, Suonatore playing it — and, when the part has
// an instrument, that instrument fed with Suonatore's MIDI. The tracks change on the main thread; the device's
// thread renders them, and only swaps under a lock it never waits for.
#pragma once

#include <array>
#include <atomic>
#include <cmath>
#include <utility>
#include <memory>
#include <mutex>
#include <string>
#include <vector>

#include "plug.h"
#include "transport.h"

namespace suonatore::host {

struct Track
{
	std::string part;
	bool muted = false;
	// The part's own channel (0–15): its notes go to the instrument's first channel; a note an expression map moved to another
	// channel keeps that one (docs/expression-design.md §5.6).
	int channel = 0;
	// Its strip, as the score's mix has its line (owner's request 2026-12-01): the fader and the place as the two
	// channels' gains — the place a balance, as Lily#'s mixCore has it (a line is stereo).
	float gainL = 1, gainR = 1;
	std::unique_ptr<Plug> suonatore;
	std::unique_ptr<Plug> instrument;
	std::array<bool, 128> sounding {};   // the instrument's notes on (let go when it is taken away)
	std::atomic<float> peak {0};         // the loudest sample since it was last asked (`level`)
	// What is heard as its sound is chosen (`audition`): notes at their times — a chord, a strum, a bass's strings one by
	// one, a drum groove (owner's request 2026-12-01: what suits the instrument). Set under the engine's lock (the device's
	// thread holds it while it renders); played from the block after, into the instrument.
	struct AuditionNote { int key = 60; double atMs = 0, lenMs = 600; };
	std::vector<AuditionNote> audition;
	bool auditionNew = false;
	double auditionPos = 0;           // samples into the plan (below 0: waiting to play it again)
	// Played again from the top when the instrument said nothing through it this long after its first notes (still reading
	// its samples — the first beat of a Groove Agent SE kit just loaded was lost while the rest was heard, 2026-12-02): this
	// many times at most, this long apart — about 8 s in all (HALion given a sound while open took over 6 s to sound it,
	// 2026-12-01); heard above this level (−100 dB). Unheard tries are let go, and the first heard ends them.
	static constexpr int AuditionTries = 12;
	static constexpr double AuditionAgainS = 0.4;
	static constexpr double AuditionProbeS = 0.25;
	// Heard: its first notes rise this far over the loudest sample of the block before them (6 dB) — the sound before still
	// ringing out is not this one heard (2026-12-02).
	static constexpr float AuditionRise = 2.0f;
	float auditionBefore = 0;
	static constexpr float AuditionSilence = 1e-5f;
	bool auditionHeard = false;
	int auditionTries = 0;
	std::array<bool, 128> auditionOn {};   // its notes sounding
	// A muted track (a part not in the score — `score { staff vn }` with `part kit` beside it) is heard while its audition
	// plays and this long after, its last notes ringing out (owner's report 2026-12-01: Groove Agent SE on such a kit part
	// was never heard as its sound was chosen); not while the score plays.
	static constexpr double AuditionRingS = 1.5;
	double auditionRing = 0;   // samples left to hear it through a mute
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

private:
	void renderBlock (float* out, int frames);

	std::mutex lock;
	std::vector<std::unique_ptr<Track>> tracks;
	double rate = 48000;
	std::atomic<float> peak {0};
	std::atomic<int> skipped {0};
	std::atomic<float> masterL {1}, masterR {1};
};

} // namespace suonatore::host
