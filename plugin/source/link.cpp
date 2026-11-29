#include "link.h"

#include <algorithm>
#include <chrono>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <sstream>

#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <winsock2.h>
#include <ws2tcpip.h>
#pragma comment(lib, "ws2_32.lib")
using Socket = SOCKET;
static const Socket NoSocket = INVALID_SOCKET;
static void closeSocket (Socket s) { closesocket (s); }
#else
#include <arpa/inet.h>
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <sys/select.h>
#include <sys/socket.h>
#include <unistd.h>
using Socket = int;
static const Socket NoSocket = -1;
static void closeSocket (Socket s) { close (s); }
#endif

namespace fs = std::filesystem;

namespace suonatore {

static constexpr int Protocol = 1;
static constexpr size_t MaxFrame = 64u * 1024u * 1024u;
static const char* PluginVersion = "0.0.1";

std::string sessionsFolder ()
{
#ifdef _WIN32
	const char* local = std::getenv ("LOCALAPPDATA");
	if (local && *local)
		return (fs::path (local) / "Suonatore" / "sessions").string ();
	const char* profile = std::getenv ("USERPROFILE");
	return (fs::path (profile ? profile : ".") / "AppData" / "Local" / "Suonatore" / "sessions").string ();
#elif defined(__APPLE__)
	const char* home = std::getenv ("HOME");
	return (fs::path (home ? home : ".") / "Library" / "Application Support" / "Suonatore" / "sessions").string ();
#else
	const char* state = std::getenv ("XDG_STATE_HOME");
	const char* home = std::getenv ("HOME");
	fs::path base = state && *state ? fs::path (state) : fs::path (home ? home : ".") / ".local" / "state";
	return (base / "suonatore" / "sessions").string ();
#endif
}

std::string pathKey (std::string p)
{
	std::replace (p.begin (), p.end (), '\\', '/');
	while (!p.empty () && p.back () == '/')
		p.pop_back ();
#if defined(_WIN32) || defined(__APPLE__)
	std::transform (p.begin (), p.end (), p.begin (), [] (unsigned char c) { return static_cast<char> (std::tolower (c)); });
#endif
	return p;
}

std::vector<SessionFile> findSessions (const std::string& folder, const std::string& path)
{
	std::vector<SessionFile> mine, others;
	std::error_code ec;
	if (!fs::is_directory (fs::u8path (folder), ec))
		return {};
	const std::string key = pathKey (path);
	for (auto& entry : fs::directory_iterator (fs::u8path (folder), ec))
	{
		if (entry.path ().extension () != ".json")
			continue;
		std::ifstream in (entry.path (), std::ios::binary);
		std::stringstream text;
		text << in.rdbuf ();
		json::Value v;
		if (!json::parse (text.str (), v) || v["protocol"].num () != Protocol || !v["port"].isNumber ())
			continue;
		SessionFile s;
		s.port = static_cast<int> (v["port"].number);
		s.token = v["token"].str ();
		bool has = false;
		for (auto& d : v["documents"].array)
		{
			s.documents.push_back (d.str ());
			has = has || (!key.empty () && pathKey (d.str ()) == key);
		}
		(has ? mine : others).push_back (std::move (s));
	}
	mine.insert (mine.end (), others.begin (), others.end ());
	return mine;
}

bool FrameReader::push (const char* data, size_t size, std::vector<std::string>& frames)
{
	pending.append (data, size);
	size_t at = 0;
	while (pending.size () - at >= 4)
	{
		const auto* b = reinterpret_cast<const unsigned char*> (pending.data () + at);
		const size_t length = b[0] | (b[1] << 8) | (b[2] << 16) | (static_cast<size_t> (b[3]) << 24);
		if (length > MaxFrame)
			return false;
		if (pending.size () - at - 4 < length)
			break;
		frames.emplace_back (pending, at + 4, length);
		at += 4 + length;
	}
	pending.erase (0, at);
	return true;
}

std::string frame (const std::string& json)
{
	std::string out (4, '\0');
	const auto n = static_cast<uint32_t> (json.size ());
	out[0] = static_cast<char> (n & 0xFF);
	out[1] = static_cast<char> ((n >> 8) & 0xFF);
	out[2] = static_cast<char> ((n >> 16) & 0xFF);
	out[3] = static_cast<char> ((n >> 24) & 0xFF);
	return out + json;
}

Link::Link (SnapshotSlot& s, Log l, Heard h) : slot (s), log (std::move (l)), heard (std::move (h))
{
#ifdef _WIN32
	WSADATA wsa;
	WSAStartup (MAKEWORD (2, 2), &wsa);
#endif
	thread = std::thread ([this] { run (); });
}

Link::~Link ()
{
	stopping = true;
	if (thread.joinable ())
		thread.join ();
#ifdef _WIN32
	WSACleanup ();
#endif
}

void Link::setTrack (const TrackRef& t)
{
	std::lock_guard<std::mutex> g (lock);
	stated = t;
	trackChanged = true;
}

void Link::setTrackName (const std::string& name)
{
	std::lock_guard<std::mutex> g (lock);
	if (name == trackName)
		return;
	trackName = name;
	trackChanged = true;
}

TrackRef Link::track () const
{
	std::lock_guard<std::mutex> g (lock);
	return stated;
}

void Link::setHost (const std::string& name, const std::string& program)
{
	std::lock_guard<std::mutex> g (lock);
	hostName = name;
	hostProgram = program;
	trackChanged = true; // the hello says it
}

std::string Link::partName () const
{
	std::lock_guard<std::mutex> g (lock);
	return stated.part.empty () ? trackName : stated.part;
}

void Link::setTransport (bool playing, double q, double bpm, int num, int den, double cycleStart, double cycleEnd, double leadMs)
{
	tPlaying.store (playing, std::memory_order_relaxed);
	tQ.store (q, std::memory_order_relaxed);
	tAt.store (std::chrono::duration<double, std::milli> (std::chrono::system_clock::now ().time_since_epoch ()).count (), std::memory_order_relaxed);
	tBpm.store (bpm, std::memory_order_relaxed);
	tNum.store (num, std::memory_order_relaxed);
	tDen.store (den, std::memory_order_relaxed);
	tCycleStart.store (cycleStart, std::memory_order_relaxed);
	tCycleEnd.store (cycleEnd, std::memory_order_relaxed);
	tLead.store (leadMs, std::memory_order_relaxed);
	tSerial.fetch_add (1, std::memory_order_release);
}

std::string Link::status () const
{
	std::lock_guard<std::mutex> g (lock);
	return lastStatus;
}

std::string Link::tempoMessage () const
{
	std::lock_guard<std::mutex> g (lock);
	return lastTempo;
}

void Link::say (const std::string& s)
{
	{
		std::lock_guard<std::mutex> g (lock);
		if (s == lastStatus)
			return;
		lastStatus = s;
	}
	if (log)
	{
		const std::string part = partName ();
		log ("[" + (part.empty () ? std::string ("?") : part) + "] " + s);
	}
}

bool Link::handle (const std::string& text, bool& refused)
{
	json::Value m;
	std::string error;
	if (!json::parse (text, m, &error))
	{
		say ("a message that is not JSON: " + error);
		return false;
	}
	const std::string type = m["type"].str ();
	if (type == "welcome")
		say ("connected");
	else if (type == "error")
	{
		say ("refused: " + m["message"].str ());
		refused = true;
		return false;
	}
	else if (type == "tempo")
	{
		{
			std::lock_guard<std::mutex> g (lock);
			lastTempo = text;
		}
		if (heard)
			heard (type, m);
	}
	else if (type == "part")
	{
		auto next = std::make_unique<Snapshot> ();
		if (snapshotOf (m, text, *next))
		{
			const auto n = next->notes.size ();
			const auto v = next->version;
			slot.publish (std::move (next));
		// (and its sound and channel, as told: what it plays with — 2026-11-29, a part heard with another's sound)
		say ("playing " + m["name"].str () + " (version " + std::to_string (v) + ", " + std::to_string (n) + " notes, program " + (m["program"].isNumber () ? std::to_string (static_cast<int> (m["program"].number)) : std::string ("none")) + ", channel " + std::to_string (static_cast<int> (m["channel"].num ()) + 1) + ")");
		}
	}
	else if (type == "sound" || type == "audio")
	{
		if (heard)
			heard (type, m);
	}
	else if (type == "status")
	{
		const std::string state = m["state"].str ();
		say (state == "ok" ? std::string ("connected") : state + ": " + m["message"].str ());
	}
	return true;
}

void Link::run ()
{
	using namespace std::chrono;
	auto pause = [this] (milliseconds ms) {
		for (auto until = steady_clock::now () + ms; !stopping && steady_clock::now () < until;)
			std::this_thread::sleep_for (milliseconds (20));
	};
	while (!stopping)
	{
		TrackRef t;
		std::string name, host, program;
		{
			std::lock_guard<std::mutex> g (lock);
			t = stated;
			name = trackName;
			host = hostName;
			program = hostProgram;
		}
		if (t.part.empty ())
			t.part = name;
		if (t.part.empty ())
		{
			say ("no part: name the track after a part, or set it in the plugin");
			pause (milliseconds (500));
			continue;
		}
		auto sessions = findSessions (sessionsFolder (), t.path);
		Socket sock = NoSocket;
		SessionFile session;
		for (auto& s : sessions)
		{
			Socket c = socket (AF_INET, SOCK_STREAM, IPPROTO_TCP);
			if (c == NoSocket)
				continue;
			sockaddr_in addr {};
			addr.sin_family = AF_INET;
			addr.sin_port = htons (static_cast<uint16_t> (s.port));
			addr.sin_addr.s_addr = htonl (INADDR_LOOPBACK);
			if (connect (c, reinterpret_cast<sockaddr*> (&addr), sizeof addr) == 0)
			{
				sock = c;
				session = s;
				break;
			}
			closeSocket (c); // a session whose VS Code is gone
		}
		if (sock == NoSocket)
		{
			say ("no session: open VS Code with Lily# and Suonatore");
			pause (seconds (1));
			continue;
		}
		int one = 1;
		setsockopt (sock, IPPROTO_TCP, TCP_NODELAY, reinterpret_cast<const char*> (&one), sizeof one);
		// No file named: the one the session has open.
		if (t.path.empty () && !session.documents.empty ())
			t.path = session.documents.front ();
		auto send = [&] (const std::string& json) {
			const std::string bytes = frame (json);
			size_t done = 0;
			while (done < bytes.size ())
			{
				const int n = ::send (sock, bytes.data () + done, static_cast<int> (bytes.size () - done), 0);
				if (n <= 0)
					return false;
				done += static_cast<size_t> (n);
			}
			return true;
		};
		auto hello = [&] {
			return send (std::string ("{\"type\":\"hello\",\"protocol\":1,\"token\":") + json::quote (session.token) +
			             ",\"plugin\":{\"name\":\"Suonatore\",\"version\":" + json::quote (PluginVersion) +
			             ",\"host\":{\"name\":" + json::quote (host) + ",\"program\":" + json::quote (program) + "}" +
			             "},\"track\":{\"path\":" + json::quote (t.path) + ",\"score\":" +
			             (t.score.empty () ? std::string ("null") : json::quote (t.score)) + ",\"part\":" + json::quote (t.part) + "}}");
		};
		trackChanged = false;
		bool ok = hello (), refused = false;
		FrameReader reader;
		unsigned sentSerial = tSerial.load ();
		auto lastSent = steady_clock::now ();
		bool lastPlaying = false;
		while (ok && !stopping)
		{
			if (trackChanged)
				break; // say hello again, perhaps to another session
			fd_set read;
			FD_ZERO (&read);
			FD_SET (sock, &read);
			timeval wait {0, 30 * 1000};
			const int ready = select (static_cast<int> (sock + 1), &read, nullptr, nullptr, &wait);
			if (ready < 0)
				break;
			if (ready > 0)
			{
				char buf[64 * 1024];
				const int n = recv (sock, buf, sizeof buf, 0);
				if (n <= 0)
					break;
				std::vector<std::string> frames;
				if (!reader.push (buf, static_cast<size_t> (n), frames))
					break;
				for (auto& f : frames)
					if (!handle (f, refused))
						ok = false;
			}
			// The transport, at most 30 times a second, and once more when it stops.
			const unsigned serial = tSerial.load (std::memory_order_acquire);
			const bool playing = tPlaying.load (std::memory_order_relaxed);
			if (serial != sentSerial && (playing || lastPlaying) && steady_clock::now () - lastSent >= milliseconds (33))
			{
				// (at: when q held, so the preview is not late by the way the word travelled — owner's report 2026-11-29)
				// (cycle: the stretch the DAW loops, so the preview lights nothing past its end before the turn is told —
				// owner's report 2026-11-29: bar 5's first note flashed at each turn of bars 3-4)
				char text[320];
				const double cs = tCycleStart.load (), ce = tCycleEnd.load ();
				char cycle[96] = "";
				if (ce > cs)
					std::snprintf (cycle, sizeof cycle, ",\"cycleStart\":%.6f,\"cycleEnd\":%.6f", cs, ce);
				// (lead: how far ahead of what is heard the DAW computes — the preview places q that much later)
				std::snprintf (text, sizeof text, "{\"type\":\"transport\",\"playing\":%s,\"q\":%.6f,\"bpm\":%.6f,\"num\":%d,\"den\":%d,\"at\":%.1f,\"lead\":%.1f%s}",
				               playing ? "true" : "false", tQ.load (), tBpm.load (), tNum.load (), tDen.load (), tAt.load (), tLead.load (), cycle);
				ok = send (text);
				sentSerial = serial;
				lastSent = steady_clock::now ();
				lastPlaying = playing;
			}
		}
		closeSocket (sock);
		if (!stopping && !trackChanged)
		{
			if (!refused)
				say ("the session ended; looking again");
			pause (refused ? seconds (3) : milliseconds (500));
		}
	}
}

} // namespace suonatore
