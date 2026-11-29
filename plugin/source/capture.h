// The DAW's own sound for Lily#'s MP4 (owner's request 2026-11-30: Cubase connected, Export → MP4 has Cubase's sound
// under the score's highlights). Suonatore Capture sits on the DAW's output (Cubase's Stereo Out) and writes what is
// heard from a quarter to a quarter, played straight through: the WAV's first sample is that quarter, so it lies under
// the score's time with no bar marks to set. A stop or a jump before the end (Stop pressed, the ruler clicked, the
// score clicked and the DAW sent elsewhere) fails it — the extension says so and nothing half-made is kept.
//
// Told by a file, not the link: the extension writes capture/request.json (an id, from, to, the WAV), the effect that
// claims the id writes capture/<id>.json as it goes (waiting, recording and where, done, failed and why).
#pragma once

#include <atomic>
#include <cstdint>
#include <cstdio>
#include <string>
#include <vector>

namespace suonatore {

/** The audio thread's half: whether to keep a block, and which of its samples. Lock-free; the samples go into a
 *  ring the writer drains. */
class Recorder
{
public:
	enum class State : int { Idle, Waiting, Recording, Done, Failed };
	enum class Why : int { None, Stopped, Jumped, NotFromStart, Overrun, Cancelled };

	explicit Recorder (size_t ringFrames = 1u << 21);

	/** The control thread: record from quarter `from` to `to` once the DAW plays through `from`. */
	void arm (double from, double to);
	void cancel ();
	/** Back to Idle (after the writer has taken Done or Failed). */
	void reset ();

	/** The audio thread, each block: the DAW's place (q at the block's first sample, quarters a sample) and what it
	 *  sounds (n samples a channel). */
	void block (bool playing, double q, double qps, const float* left, const float* right, int n);

	State state () const { return static_cast<State> (st.load (std::memory_order_acquire)); }
	Why why () const { return static_cast<Why> (whyNow.load (std::memory_order_acquire)); }
	/** The quarter reached (recording), or where it failed. */
	double at () const { return atQ.load (std::memory_order_acquire); }

	/** The writer: the samples kept since, interleaved left and right, appended to `out`; how many frames. */
	size_t drain (std::vector<float>& out);

	/** How far off the expected place a block may start and still be the same playing (quarters). */
	static constexpr double Slack = 0.02;

private:
	void fail (Why w, double q);
	bool push (const float* left, const float* right, int from, int to);

	std::atomic<int> st {static_cast<int> (State::Idle)};
	std::atomic<int> whyNow {static_cast<int> (Why::None)};
	std::atomic<double> fromQ {0}, toQ {0}, atQ {0};
	double expected = 0;   // (the audio thread's) where the next block should start
	std::vector<float> ring;
	size_t frames;
	std::atomic<size_t> head {0}, tail {0};   // in frames: head written by the audio thread, tail by the writer
};

const char* whyText (Recorder::Why w);

/** A stereo 32-bit float WAV written as it comes; the sizes put in at the end. */
class WavWriter
{
public:
	~WavWriter ();
	bool open (const std::string& path, double sampleRate);
	void write (const std::vector<float>& interleaved, size_t frameCount);
	/** The header's sizes; false when the file could not be written whole. */
	bool close ();
	/** Closes and deletes it (a capture that failed: nothing half-made kept). */
	void discard ();
	bool isOpen () const { return file != nullptr; }

private:
	std::FILE* file = nullptr;
	std::string name;
	uint64_t dataBytes = 0;
	bool ok = true;
};

/** Where the request and the statuses are: beside the sessions' folder. */
std::string captureFolder ();

struct CaptureRequest
{
	std::string id;
	double from = 0, to = 0;
	std::string file;   // the WAV to write
	bool cancel = false;
};

/** The request in `folder` (request.json); false when there is none, or it cannot be read. */
bool readCaptureRequest (const std::string& folder, CaptureRequest& out);
/** Claims the id for this effect alone (the first to make <id>.claim); false when another has it. */
bool claimCapture (const std::string& folder, const std::string& id);
/** Writes <id>.json whole (a file written beside and renamed over it). */
void writeCaptureStatus (const std::string& folder, const std::string& id, const std::string& json);

} // namespace suonatore
