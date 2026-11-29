// A voice's track (owner's request 2026-11-29: the singing voice in the DAW too): the voice Cantoria sang
// for a part, as audio — a WAV and the second of the score its first sample sounds at (Lily#'s stems) — played
// where the DAW is. The DAW's place in quarter notes is put in the score's seconds by Lily#'s tempo map (the
// one the DAW is made to run by), so the voice keeps to the bars whatever the tempo does.
#pragma once

#include <atomic>
#include <chrono>
#include <memory>
#include <mutex>
#include <string>
#include <vector>

#include "json.h"

namespace suonatore {

/** How much earlier a looped round of the voice ends, faded, and how long before the turn the next round's first consonant is
 *  sung (a loop from the score's 0): the next consonant's room, as the preview's VOICE_TAIL_S. */
constexpr double VoiceTailS = 0.12;

struct Clip
{
	std::string file;
	double at = 0;         // the score's second its first sample sounds at (may be below 0)
	double rate = 48000;
	std::vector<float> left, right;
};

/** Reads a WAV (PCM 16, 24 or 32 bit, or 32-bit float; mono or stereo); false (and why) when it cannot. */
bool readWav (const std::string& path, Clip& out, std::string& why);

/** Lily#'s tempo map (the `tempo` message): the score's second at a quarter. */
struct TempoMap
{
	std::vector<std::pair<double, double>> rows; // (quarter, bpm), by quarter
	double secondsAt (double q) const;
	double bpmAt (double q) const;
	/** Whether the DAW plays this map's tempo here: within 0.05 bpm (a tempo goes through MIDI's microseconds),
	 *  a change within 0.05 quarter counting as here (a block may begin just before one). */
	bool agrees (double q, double dawBpm) const;
};

/** The tempo map of a `tempo` message; false when it is not one. */
bool tempoOf (const json::Value& m, TempoMap& out);

/** Something another thread hands to the audio thread without a lock; an old one is freed a while later. */
template <typename T>
class Slot
{
public:
	~Slot ()
	{
		delete current.load ();
		for (auto& [_, p] : retired)
			delete p;
	}
	const T* load () const { return current.load (std::memory_order_acquire); }
	void publish (std::unique_ptr<T> next)
	{
		T* old = current.exchange (next.release (), std::memory_order_acq_rel);
		std::lock_guard<std::mutex> g (lock);
		const auto now = std::chrono::steady_clock::now ();
		std::erase_if (retired, [&] (auto& r) {
			if (now - r.first < std::chrono::seconds (5))
				return false;
			delete r.second;
			return true;
		});
		if (old)
			retired.emplace_back (now, old);
	}

private:
	std::atomic<T*> current {nullptr};
	std::mutex lock;
	std::vector<std::pair<std::chrono::steady_clock::time_point, T*>> retired;
};

/** Adds the clip, from the score's second `seconds`, to n samples at `sampleRate` (the clip's own rate read
 *  across, linearly), each sample times a gain that moves by `gainStep` a sample from `gain` toward `target`
 *  (a voice fading out when the DAW's tempo leaves the score's, in again when it comes back); `gain` is left
 *  where it ends. */
void playClip (const Clip& clip, double seconds, double sampleRate, float* left, float* right, int n,
               float& gain, float target, float gainStep);

} // namespace suonatore
