// The plugin's own sound (owner's decision 2026-11-29: REAPER's own instruments sound thin; the score is to
// sound as Lily#'s preview does): the preview's sound font (.sf2, .sf3), played by TinySoundFont, the part's
// General MIDI sound on its channel (the kit on channel 10). A font is read once in the DAW's process and
// shared by every track (each plays a copy of its own over the same samples); reading it — seconds, for a
// compressed .sf3 — is done off the audio thread, and the synth is handed over when it is ready.
#pragma once

#include <atomic>
#include <memory>
#include <mutex>
#include <string>
#include <vector>

struct tsf;

namespace suonatore {

/** The level a track plays at, below the font's own (owner's report 2026-11-29: the score clipped in REAPER and
 *  Cubase). TinySoundFont plays every channel at full volume — about 4 dB over a GM synth's default (CC 7 at
 *  100) — and a flute alone at velocity 90 peaked at -6 dBFS: tracks added up on the DAW's master went over.
 *  11 dB down leaves the headroom a DAW's track is given (a flute's A4 at velocity 100 near -23 dBFS, the tests' check);
 *  the faders raise it. It is also Lily#'s own level: Zunda-to-Metan-no-Jikoshokai.lys with the voices panned hard left
 *  and the keys, bass and kit hard right, recorded here and exported by Lily#, the band over the voices the same in
 *  every passage, soft or loud (velocity as Lily#'s synth turns it into level: third_party/tsf.h, SUONATORE) —
 *  Lily#'s Lab sessions/p1432/voice-level, mix tsf. */
constexpr float TrackGainDb = -11.0f;
/** A voice's track: the voice's WAV as it comes, as Lily#'s preview and exports mix it over their synth — so the voices
 *  stand over the band as they do there (owner's report 2026-12-04: "the voices very quiet" once a part named a VST3 sound
 *  and Suonatore's own player took over). At -10 dB, like the instruments once were, they sat 12 dB lower than in Lily#:
 *  the chorus of Zunda-to-Metan, voices panned hard left and the band hard right, voices over band +5.6 dB in Lily#'s
 *  export and -6.6 dB here. Suonatore Host keeps its mix under full scale itself (host/engine.h LimitAt). */
constexpr float VoiceGain = 1.0f; // 0 dB

/** One track's synth: a copy over a shared font. Used by the audio thread alone once handed over. */
class Synth
{
public:
	Synth (std::shared_ptr<tsf> font, std::string path);
	~Synth ();
	Synth (const Synth&) = delete;
	Synth& operator= (const Synth&) = delete;

	const std::string& path () const { return file; }
	/** The output: the rate and how many samples a block may have (no memory taken while it plays). */
	void prepare (double sampleRate, int maxBlock);
	/** The part's sound on every channel it uses: its General MIDI program, the kit on channel 10. */
	void program (int program);
	void noteOn (int ch, int key, int vel);
	void noteOff (int ch, int key);
	void pedal (int ch, int value);
	void silence ();
	/** The voices sounding (a note's release too). */
	int voices () const;
	/** Renders `n` samples into two channels, added to nothing (it writes them). */
	void render (float* left, float* right, int n);

private:
	std::shared_ptr<tsf> master;
	tsf* voice = nullptr;
	std::string file;
	std::vector<float> interleaved;
	int lastProgram = -2;
};

/** Reads a font, or gives the one this process has read already; null (and why) when it cannot. */
std::shared_ptr<tsf> loadFont (const std::string& path, std::string& why);

/** The synth the audio thread plays: handed over from another thread without a lock, an old one freed a
 *  while later (as SnapshotSlot). */
class SynthSlot
{
public:
	~SynthSlot ();
	Synth* load () const { return current.load (std::memory_order_acquire); }
	void publish (std::unique_ptr<Synth> next);

private:
	std::atomic<Synth*> current {nullptr};
	std::mutex retiredLock;
	std::vector<std::pair<long long, Synth*>> retired;
};

} // namespace suonatore
