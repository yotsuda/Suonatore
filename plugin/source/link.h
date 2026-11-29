// The plugin's side of the wire (docs/DESIGN.md §2): a thread that finds the VS Code window's session,
// says hello for the track, and publishes each part it is told into the snapshot the audio thread plays.
// The audio thread only writes the transport into atomics; it never waits on this.
#pragma once

#include <atomic>
#include <functional>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

#include "player.h"

namespace suonatore {

struct TrackRef
{
	std::string path;  // the .lys; empty: the one the session has open
	std::string score; // empty: the first
	std::string part;  // empty: the DAW's track name
};

/** The sessions' folder for this user (docs/DESIGN.md §2.1). */
std::string sessionsFolder ();

/** The same file however it is spelt (separators; the case on Windows and macOS). */
std::string pathKey (std::string path);

struct SessionFile
{
	int port = 0;
	std::string token;
	std::vector<std::string> documents;
};

/** The sessions in `folder`, the ones with `path` open first. */
std::vector<SessionFile> findSessions (const std::string& folder, const std::string& path);

/** Cuts the bytes as they come into frames (docs/DESIGN.md §2.2); false on a frame too large. */
class FrameReader
{
public:
	bool push (const char* data, size_t size, std::vector<std::string>& frames);

private:
	std::string pending;
};

/** A frame: the length and the text. */
std::string frame (const std::string& json);

class Link
{
public:
	using Log = std::function<void (const std::string&)>;
	using Heard = std::function<void (const std::string& type, const json::Value& message)>;
	/** heard: the messages the plugin acts on itself — `sound`, `audio`, `tempo` (docs/DESIGN.md §2.4) — on the link's thread. */
	Link (SnapshotSlot& slot, Log log, Heard heard = {});
	~Link ();

	/** The track as the state says it; and the DAW's name for the track (the part when the state names none). */
	void setTrack (const TrackRef& track);
	void setTrackName (const std::string& name);
	/** The DAW the plugin is in: its name (as it says) and its program — told in the hello, so that
	 *  VS Code knows the DAW is installed, wherever (docs/DESIGN.md §2.3). */
	void setHost (const std::string& name, const std::string& program);
	TrackRef track () const;
	/** The part played: the state's, else the DAW's track name. */
	std::string partName () const;

	/** From the audio thread: lock-free. */
	/** cycleStart < cycleEnd: the DAW plays that stretch round and round (the preview lights nothing past its end). */
	void setTransport (bool playing, double q, double bpm, int num, int den, double cycleStart = 0, double cycleEnd = 0, double leadMs = 0);

	/** What the session last said: "connected", "noPart: …", "error: …", "no session", … */
	std::string status () const;
	/** The last tempo message, as it came (L3: the tempo check). */
	std::string tempoMessage () const;

private:
	void run ();
	void say (const std::string& s);
	bool handle (const std::string& text, bool& refused);

	SnapshotSlot& slot;
	Log log;
	Heard heard;
	mutable std::mutex lock;
	TrackRef stated;
	std::string trackName;
	std::string hostName, hostProgram;
	std::string lastStatus, lastTempo;
	std::atomic<bool> trackChanged {true};
	std::atomic<bool> stopping {false};
	std::atomic<bool> tPlaying {false};
	std::atomic<double> tQ {0}, tBpm {120};
	std::atomic<double> tAt {0};   // when tQ held: the system clock's milliseconds since 1970 (the preview places q at it)
	std::atomic<int> tNum {4}, tDen {4};
	std::atomic<double> tCycleStart {0}, tCycleEnd {0};
	std::atomic<double> tLead {0};   // how far ahead of what is heard the DAW computes, ms (Ahead)
	std::atomic<unsigned> tSerial {0};
	std::thread thread;
};

} // namespace suonatore
