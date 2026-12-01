// What a track plays (Lily# docs/daw-link-design.md §3): the notes of its part at their places in quarter
// notes — a snapshot the audio thread reads and never waits for — and the player that, block by block,
// turns the DAW's place into note-ons and note-offs. A note sounding when a new snapshot comes keeps its
// own end; what is not yet sounding comes from the new one. No VST3 here: the tests drive it directly.
#pragma once

#include <algorithm>
#include <cmath>
#include <array>
#include <atomic>
#include <chrono>
#include <cstdint>
#include <memory>
#include <mutex>
#include <string>
#include <vector>

#include "json.h"

namespace suonatore {

/** Where a host's block crosses its cycle's end, the samples before it — the rest plays from the cycle's start
 *  (Cubase hands the block across the end whole, and the next one starts past the cycle's start: the notes on
 *  its first beat went unplayed — owner's report 2026-11-29). `samples` when it does not cross. */
int cycleSplit (double qStart, double quartersPerSample, int samples, bool cycle, double cycleStart, double cycleEnd);

struct Note
{
	double q = 0, len = 0;
	uint8_t key = 60, vel = 90, ch = 0;
};

struct Pedal
{
	double q = 0;
	bool down = false;
	uint8_t ch = 0;
};

/** A controller's value from a place on (an expression map's dynamics: docs/expression-design.md). */
struct Cc
{
	double q = 0;
	uint8_t controller = 11, value = 0, ch = 0;
};

/** A change of sound at a place (an expression map's): the MIDI messages that call it up — keyswitches (0x9n, struck short),
 *  controllers (0xBn), a program change (0xCn), each on its channel n. */
struct Switch
{
	static constexpr size_t MaxMessages = 8;
	struct Message
	{
		uint8_t status = 0, data1 = 0, data2 = 0;
	};
	double q = 0;
	std::array<Message, MaxMessages> messages {};
	uint8_t count = 0;
};

struct Snapshot
{
	int version = 0;
	std::string name;
	int channel = 0;
	/** The part's General MIDI program (0–127); -1: none (drums alone). */
	int program = -1;
	bool muted = false;
	std::vector<Note> notes;   // by place
	std::vector<Pedal> pedals; // by place
	std::vector<Cc> ccs;       // by place
	std::vector<Switch> switches; // by place
	/** The part message as it came (docs/DESIGN.md §2.4): kept in the plugin's state. */
	std::string message;
};

/** The snapshot of a `part` message; false when it is not one. */
bool snapshotOf (const json::Value& part, std::string message, Snapshot& out);

/** The snapshot the audio thread plays: published from another thread, read without a lock. An old one
 *  is kept a while before it is freed, so a block still reading it finishes first. */
class SnapshotSlot
{
public:
	~SnapshotSlot ();
	/** The audio thread's read. */
	const Snapshot* load () const { return current.load (std::memory_order_acquire); }
	/** Another thread's write; frees what was retired long enough ago. */
	void publish (std::unique_ptr<Snapshot> next);

private:
	std::atomic<Snapshot*> current {nullptr};
	std::mutex retiredLock;
	std::vector<std::pair<std::chrono::steady_clock::time_point, Snapshot*>> retired;
};

struct MidiOut
{
	// AllOff: every note the synth sounds let go, at a jump or a stop — whatever the player knows of (a note's end lost
	// anywhere is ended there; owner's report 2026-11-29: REAPER's Play pressed again and again, the bass held a note).
	// Cc: a controller (an expression map's dynamics) — at one sample before the notes struck, so their attack hears it.
	// Program: a program change (an expression map's), key the program — before the notes struck too.
	enum class Kind : uint8_t { AllOff = 0, Off = 1, On = 2, Pedal = 3, Cc = 4, Program = 5 };
	int offset = 0; // the sample in the block
	Kind kind = Kind::On;
	uint8_t ch = 0, key = 0, vel = 0; // a pedal: key 64, vel its value; a controller: key its number, vel its value
};

class Player
{
public:
	static constexpr size_t MaxSounding = 256;
	static constexpr size_t MaxOut = 1024;

	/** One block: the DAW's place at its start, how far a sample goes (quarters), how many samples. The
	 *  events land in `out` in order (allocates nothing: `out` has MaxOut room from the start). `base`: the
	 *  host's block split in two at a cycle's end (`cycleSplit`), the sample this part starts at. */
	void block (const Snapshot* snapshot, bool playing, double qStart, double quartersPerSample, int samples, std::vector<MidiOut>& out, int base = 0);
	/** Every sounding note off, and the pedals up (stopped, moved, or bypassed). */
	void silence (std::vector<MidiOut>& out, int offset = 0);
	size_t sounding () const { return count; }

	/** A place further than this from where the last block ended is a jump (a loop, a seek) — or than twice
	 *  the last block's length: a tempo change inside a block puts the next one off the end foreseen by the
	 *  old tempo (162 to 80 bpm: by half the block), and a DAW computing ahead hands big blocks (owner's report
	 *  2026-11-29: the first notes after a tempo change were cut, taken for a jump). */
	static constexpr double JumpTolerance = 0.02;
	/** A step ahead up to this (quarters) goes on playing, the notes in the step played late, rather than a seek. */
	static constexpr double CatchUp = 0.5;
	/** How long a keyswitch struck again at a playback's start is held (quarters). */
	static constexpr double SwitchLength = 1.0 / 64;
	/** How many jumps were taken, and the last one's places (read by another thread, for the log). */
	std::atomic<int> jumps {0};
	std::atomic<double> jumpFrom {0}, jumpTo {0};

private:
	struct Sounding
	{
		double end;
		uint8_t key, ch;
	};
	std::array<Sounding, MaxSounding> active {};
	size_t count = 0;
	std::array<bool, 16> pedalDown {};
	bool wasPlaying = false;
	double lastEnd = 0;
	double lastLength = 0; // the last block's length, in quarters

	void emit (std::vector<MidiOut>& out, MidiOut e) const
	{
		if (out.size () < out.capacity ())
			out.push_back (e);
	}
	/** A change of sound's messages at `at`: a keyswitch struck and held SwitchLength from `q`. */
	void strike (std::vector<MidiOut>& out, const Switch& s, int at, double q);
};

/** How far the DAW computes ahead of what is heard (ms): the blocks' length since the play began, less the time gone by.
 *  A DAW computes ahead (REAPER's anticipative FX, Cubase's ASIO-Guard): the place a block tells is not yet heard, and
 *  lit at once the notes ran ahead of the sound and the first ones were never lit (owner's report 2026-11-29, REAPER at
 *  240 bpm: the first place told was q 0.77). Counted from 0 again where the DAW computes ahead anew: a start, a seek
 *  (REAPER fills ahead again — counted on, the lead grew by 0.2 s at every Play pressed while it played), a block after a
 *  pause of the blocks (a pause: the time went on, nothing computed — counted on, it fell below 0 and stayed). A cycle's
 *  turn is computed on without a pause: kept. */
class Ahead
{
public:
	/** A block begins at q, ending at qEnd: playing or not, the wall clock (ms), its length (s), the cycle (start < end:
	 *  on). The lead before it, in ms (0 to 2000). */
	double block (bool playing, double nowMs, double seconds, double q = 0, double qEnd = 0, double cycleStart = 0, double cycleEnd = 0)
	{
		if (!playing) { was = false; return 0; }
		const double blockQ = qEnd - q;
		const bool jumped = was && std::abs (q - lastEnd) > std::max (0.02, 2 * std::max (blockQ, lastBlockQ));
		// (a turn: from the cycle's end to its start — a seek to the cycle's start from inside it is a seek)
		const double room = 2 * std::max (blockQ, lastBlockQ) + 0.02;
		const bool turned = jumped && cycleEnd > cycleStart && lastEnd >= cycleEnd - room && q >= cycleStart - 1e-6 && q < cycleStart + room;
		const bool paused = was && nowMs - lastMs > 250;
		if (!was || (jumped && !turned) || paused) { was = true; startMs = nowMs; done = 0; }
		lastEnd = qEnd;
		lastBlockQ = blockQ;
		lastMs = nowMs;
		const double lead = done * 1000 - (nowMs - startMs);
		done += seconds;
		return lead < 0 ? 0 : lead > 2000 ? 2000 : lead;
	}

private:
	bool was = false;
	double startMs = 0, done = 0, lastEnd = 0, lastBlockQ = 0, lastMs = 0;
};

} // namespace suonatore
