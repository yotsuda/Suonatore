// suonatore-host (docs/host-design.md): a small DAW for one .lys — per part, Suonatore playing it into a VST3
// instrument (or through its own sound font), mixed to the sound card. VS Code's Suonatore drives it: one JSON
// command a line on stdin, one JSON event a line on stdout (§3). The main thread runs the windows (the instruments'
// own) and the commands; the device's thread renders.

#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <ole2.h>
#include <shellapi.h>

#include <algorithm>
#include <chrono>
#include <cstdio>
#include <deque>
#include <functional>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <map>
#include <mutex>
#include <sstream>
#include <string>
#include <thread>

#include "pluginterfaces/gui/iplugviewcontentscalesupport.h"
#include "public.sdk/source/vst/hosting/hostclasses.h"
#include "public.sdk/source/vst/hosting/plugprovider.h"
#include "public.sdk/source/vst/utility/stringconvert.h"

#include "engine.h"
#include "json.h"
#include "measure.h"
#include "wasapi.h"

using namespace Steinberg;
using namespace Steinberg::Vst;
namespace fs = std::filesystem;
using suonatore::json::Value;
using suonatore::json::quote;

namespace suonatore::host {
namespace {

constexpr UINT WM_COMMANDS = WM_APP + 1;
constexpr ParamID SoundParam = 0;   // Suonatore's own sound (plugin.h)

class HostApp : public HostApplication
{
public:
	tresult PLUGIN_API getName (String128 name) override
	{
		return StringConvert::convert ("Suonatore Host", name) ? kResultTrue : kInternalError;
	}
};

std::mutex sayLock;
void say (const std::string& json)
{
	std::lock_guard<std::mutex> g (sayLock);
	std::fwrite (json.data (), 1, json.size (), stdout);
	std::fputc ('\n', stdout);
	std::fflush (stdout);
}
void log (const std::string& text) { say ("{\"event\":\"log\",\"text\":" + quote (text) + "}"); }
void error (const std::string& text) { say ("{\"event\":\"error\",\"message\":" + quote (text) + "}"); }

std::string utf8 (const fs::path& p)
{
	const auto s = p.u8string ();
	return std::string (reinterpret_cast<const char*> (s.data ()), s.size ());
}

std::wstring wide (const std::string& s)
{
	const int n = MultiByteToWideChar (CP_UTF8, 0, s.data (), static_cast<int> (s.size ()), nullptr, 0);
	std::wstring w (static_cast<size_t> (n), L'\0');
	MultiByteToWideChar (CP_UTF8, 0, s.data (), static_cast<int> (s.size ()), w.data (), n);
	return w;
}

bool readFile (const fs::path& p, std::string& out)
{
	std::ifstream f (p, std::ios::binary);
	if (!f)
		return false;
	std::ostringstream s;
	s << f.rdbuf ();
	out = s.str ();
	return true;
}

bool writeFile (const fs::path& p, const std::string& data)
{
	std::error_code ec;
	fs::create_directories (p.parent_path (), ec);
	const fs::path tmp = p.string () + ".tmp";
	{
		std::ofstream f (tmp, std::ios::binary | std::ios::trunc);
		if (!f)
			return false;
		f.write (data.data (), static_cast<std::streamsize> (data.size ()));
		if (!f)
			return false;
	}
	fs::rename (tmp, p, ec);
	return !ec;
}

/** A part's name as a file's: the characters Windows refuses, and control characters, as _. */
std::string fileName (const std::string& part)
{
	std::string s;
	for (unsigned char c : part)
		s += (c < 32 || std::string ("<>:\"/\\|?*").find (static_cast<char> (c)) != std::string::npos) ? '_' : static_cast<char> (c);
	return s.empty () ? "_" : s;
}

// ---------------------------------------------------------------------------------------------------------------
// An instrument's window: the plugin's own view in a window of ours.

struct Editor : public IPlugFrame
{
	HWND hwnd = nullptr;
	IPtr<IPlugView> view;
	std::string part;
	std::function<void (Editor*)> closed;
	// Every TickMs while it is open (the sounds heard in it: owner's decision 2026-12-01): the state looked at.
	static constexpr UINT TickMs = 2000;
	std::function<void (Editor*)> tick;
	size_t lastState = 0;   // the state's hash at the last tick (0: not yet seen)
	// Going down its list of sounds (`scanStep`, owner's request 2026-12-01: every sound kept without a click each): the part
	// of its window that last had the keyboard (where the owner clicked the list), the state before the keys, and how long
	// to wait for the next sound — looked at every ScanTickMs.
	static constexpr UINT ScanTickMs = 50;
	// Enter this long after Down (owner's report 2026-12-01: posted together, Down moved the selection and Enter loaded
	// nothing — HALion moves its selection a moment later).
	static constexpr ULONGLONG EnterAfterMs = 250;
	// A new state answered once it has rested this long (2026-12-02, Groove Agent SE: an instrument that keeps its list's
	// selection in its state changes it at Down, before the sound is loaded — answered then, the same name ended the scan).
	static constexpr ULONGLONG SettleMs = 700;
	HWND focus = nullptr;
	size_t scanFrom = 0, scanSeen = 0;
	ULONGLONG scanUntil = 0, enterAt = 0, scanSeenAt = 0;
	bool enterSent = true;
	std::string keysTo = "{}";   // (where the step's keys went: told with its answer, for the log)
	std::function<void (Editor*)> scanTick;
	// The scan's start (`scanArm`, owner's request 2026-12-02: the start made steady): the owner's click on the list's first
	// sound, seen by a mouse hook on the host's own thread (no other program's mouse), is the start — once the clicks have
	// rested ArmQuietMs (a double-click's second, the sound's load) and the window is in front. Only a click in the list gives
	// Groove Agent SE's list the keyboard (owner's reports 2026-12-02: after its title bar, Alt+Tab or VS Code's Start, the
	// typed keys moved nothing).
	static constexpr ULONGLONG ArmQuietMs = 1200;
	static constexpr UINT ArmTickMs = 100;
	bool armed = false;
	ULONGLONG armClickAt = 0;   // (the last click in the window since armed; 0: none yet)
	std::function<void (Editor*)> armTick;
	static inline std::vector<Editor*> armedEditors;
	static inline HHOOK mouseHook = nullptr;

	static LRESULT CALLBACK mouseProc (int code, WPARAM wp, LPARAM lp)
	{
		if (code == HC_ACTION && (wp == WM_LBUTTONDOWN || wp == WM_LBUTTONUP || wp == WM_LBUTTONDBLCLK))
			if (auto* ms = reinterpret_cast<const MOUSEHOOKSTRUCT*> (lp))
				for (Editor* e : armedEditors)
					if (ms->hwnd == e->hwnd || IsChild (e->hwnd, ms->hwnd))
						e->armClickAt = GetTickCount64 ();
		return CallNextHookEx (mouseHook, code, wp, lp);
	}

	void arm (bool on)
	{
		if (on == armed)
			return;
		armed = on;
		armClickAt = 0;
		if (on)
		{
			armedEditors.push_back (this);
			if (!mouseHook)
				mouseHook = SetWindowsHookExW (WH_MOUSE, mouseProc, nullptr, GetCurrentThreadId ());
			SetTimer (hwnd, 3, ArmTickMs, nullptr);
		}
		else
		{
			std::erase (armedEditors, this);
			if (armedEditors.empty () && mouseHook)
			{
				UnhookWindowsHookEx (mouseHook);
				mouseHook = nullptr;
			}
			if (hwnd)
				KillTimer (hwnd, 3);
		}
	}

	tresult PLUGIN_API resizeView (IPlugView* v, ViewRect* r) override
	{
		if (!r || v != view.get () || !hwnd)
			return kInvalidArgument;
		RECT rc {0, 0, r->getWidth (), r->getHeight ()};
		AdjustWindowRectExForDpi (&rc, GetWindowLong (hwnd, GWL_STYLE), FALSE, GetWindowLong (hwnd, GWL_EXSTYLE), GetDpiForWindow (hwnd));
		SetWindowPos (hwnd, nullptr, 0, 0, rc.right - rc.left, rc.bottom - rc.top, SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE);
		view->onSize (r);
		return kResultTrue;
	}
	tresult PLUGIN_API queryInterface (const TUID iid, void** obj) override
	{
		if (FUnknownPrivate::iidEqual (iid, IPlugFrame::iid) || FUnknownPrivate::iidEqual (iid, FUnknown::iid))
		{
			*obj = static_cast<IPlugFrame*> (this);
			return kResultTrue;
		}
		*obj = nullptr;
		return kNoInterface;
	}
	uint32 PLUGIN_API addRef () override { return 1000; }
	uint32 PLUGIN_API release () override { return 1000; }

	void detach ()
	{
		if (view)
		{
			view->setFrame (nullptr);
			view->removed ();
			view = nullptr;
		}
	}
};

LRESULT CALLBACK editorProc (HWND hwnd, UINT msg, WPARAM wp, LPARAM lp)
{
	auto* e = reinterpret_cast<Editor*> (GetWindowLongPtrW (hwnd, GWLP_USERDATA));
	switch (msg)
	{
		case WM_SIZE:
			if (e && e->view)
			{
				ViewRect r {0, 0, LOWORD (lp), HIWORD (lp)};
				e->view->onSize (&r);
			}
			return 0;
		case WM_DPICHANGED:
			// (moved to a screen of another scale: the view told, the window where Windows suggests)
			if (e && e->view)
				if (auto scale = U::cast<IPlugViewContentScaleSupport> (e->view))
					scale->setContentScaleFactor (HIWORD (wp) / 96.f);
			if (const RECT* s = reinterpret_cast<const RECT*> (lp))
				SetWindowPos (hwnd, nullptr, s->left, s->top, s->right - s->left, s->bottom - s->top, SWP_NOZORDER | SWP_NOACTIVATE);
			return 0;
		case WM_TIMER:
			if (e && wp == 1 && e->tick)
				e->tick (e);
			if (e && wp == 2 && e->scanTick)
				e->scanTick (e);
			if (e && wp == 3 && e->armTick)
				e->armTick (e);
			return 0;
		case WM_CLOSE:
			KillTimer (hwnd, 1);
			KillTimer (hwnd, 2);
			SetWindowLongPtrW (hwnd, GWLP_USERDATA, 0);
			if (e)
			{
				e->arm (false);   // (out of the mouse hook's list before it is deleted)
				e->detach ();
				if (e->closed)
					e->closed (e);   // (deletes e)
			}
			DestroyWindow (hwnd);
			return 0;
	}
	return DefWindowProcW (hwnd, msg, wp, lp);
}

// ---------------------------------------------------------------------------------------------------------------

class Host
{
public:
	Host (std::string suonatorePath, bool offline) : suonatorePath (std::move (suonatorePath)), offline (offline) {}

	bool start ()
	{
		std::string why;
		// (`--offline`: no sound card — the engine rendered by `render`, on this thread, as fast as it goes)
		if (offline)
		{
			engine.setRate (OfflineRate);
			char line[160];
			std::snprintf (line, sizeof line, "{\"event\":\"ready\",\"sampleRate\":%.0f,\"block\":%d,\"latencyMs\":0,\"offline\":true}", OfflineRate, Engine::Block);
			say (line);
			return true;
		}
		if (!device.start (Engine::Block, [this] (float* out, int frames) { engine.render (out, frames); }, why))
		{
			error ("no sound: " + why);
			return false;
		}
		engine.setRate (device.rate ());
		char line[256];
		std::snprintf (line, sizeof line, "{\"event\":\"ready\",\"sampleRate\":%.0f,\"block\":%d,\"latencyMs\":%.1f}", device.rate (), Engine::Block, device.latencyMs ());
		say (line);
		return true;
	}

	void stop ()
	{
		saveAll ();
		for (auto& [part, e] : editors)
			if (e->hwnd)
			{
				e->detach ();
				DestroyWindow (e->hwnd);
			}
		editors.clear ();
		if (!offline)
			device.stop ();
		engine.swap ({});
	}

	/** A command for the transport, done here at once on the reader's thread — not behind a sound loading on the main thread
	 *  (Lily#'s question 7, 2026-12-02: the preview plays as the host wakes, each part to its VST3 sound as it is ready; a kit
	 *  took 7 s to load, and Play waited behind it). The transport has a lock of its own and calls no plugin. False: not one. */
	bool handleNow (const std::string& line)
	{
		if (line.find ("\"cmd\":\"renderCancel\"") != std::string::npos)
		{
			renderCancelled.store (true);
			return true;
		}
		if (line.find ("\"cmd\":\"play\"") == std::string::npos && line.find ("\"cmd\":\"loop\"") == std::string::npos &&
		    line.find ("\"cmd\":\"pause\"") == std::string::npos && line.find ("\"cmd\":\"stop\"") == std::string::npos)
			return false;
		Value m;
		return json::parse (line, m) && transport (m);
	}

	/** The transport's command; false: not one. */
	bool transport (const Value& m)
	{
		const std::string cmd = m["cmd"].str ();
		const double q = m["q"].num ();
		const double to = m["to"].isNumber () ? m["to"].number : -1;
		const bool repeat = m["repeat"].isBool () && m["repeat"].boolean;
		if (cmd == "play")
			engine.transport.play (q, to, repeat);
		else if (cmd == "loop")
			engine.transport.loop (q, to, repeat);
		else if (cmd == "pause")
			engine.transport.pause ();
		else if (cmd == "stop")
			engine.transport.stop ();
		else
			return false;
		// (every instrument's notes let go — Engine::letGoAll; not for the loop's range changed as it plays on)
		if (cmd != "loop")
			engine.letGoAll ();
		return true;
	}

	void handle (const std::string& line)
	{
		Value m;
		std::string why;
		if (!json::parse (line, m, &why))
		{
			error ("not a command (" + why + "): " + line.substr (0, 80));
			return;
		}
		const std::string cmd = m["cmd"].str ();
		if (cmd == "open")
			open (m);
		else if (cmd == "song")
			song (m);
		else if (transport (m))
		{
			// (one the reader's pre-check let by)
		}
		else if (cmd == "assign")
		{
			assign (m["part"].str (), m["plugin"].str (), m["uid"].str (), m["sound"].str (), m["preset"].str (), m["presetName"].str (),
			        !m["show"].isBool () || m["show"].boolean);
			shift (m["part"].str (), static_cast<int> (m["shift"].num (0)));
		}
		else if (cmd == "shift")
			shift (m["part"].str (), static_cast<int> (m["semitones"].num (0)));
		else if (cmd == "presets")
			presets (m["part"].str ());
		else if (cmd == "savePreset")
			savePreset (m["part"].str (), m["name"].str (), m["heard"].isBool () && m["heard"].boolean);
		else if (cmd == "audition" && engine.transport.isPlaying ())
		{
			// (while the score plays, a sound changed is heard in the score — the audition's notes would sound over it: owner's
			// request 2026-12-01)
		}
		else if (cmd == "audition")
		{
			// notes: [[key, at ms, length ms], …] (what suits the instrument: VS Code's choice); else one key for ms.
			std::vector<Track::AuditionNote> plan;
			for (auto& n : m["notes"].array)
				plan.push_back ({static_cast<int> (n.at (0).num (60)) & 127, n.at (1).num (), n.at (2).num (600)});
			if (plan.empty ())
				plan.push_back ({static_cast<int> (m["key"].num (60)) & 127, 0, m["ms"].num (600)});
			engine.with ([&] (auto& tracks) {
				for (auto& t : tracks)
					if (t->part == m["part"].str ())
					{
						t->audition = plan;
						t->auditionNew = true;
						t->probeVelocity = static_cast<float> (std::clamp (m["probe"].num (0.75), 0.01, 1.0));
						t->steady = m["steady"].isBool () && m["steady"].boolean;
					}
			});
		}
		else if (cmd == "level")
			level ();
		else if (cmd == "record")
			record (m["file"].str (), m["to"].num ());
		else if (cmd == "recordState")
			recordState ();
		else if (cmd == "render")
			render (m);
		else if (cmd == "recordCancel")
		{
			engine.recorder.cancel ();
			engine.transport.stop ();
			engine.letGoAll ();
		}
		else if (cmd == "programs")
		{
			std::string j;
			engine.with ([&] (auto& tracks) { for (auto& t : tracks) if (t->part == m["part"].str () && t->instrument) j = t->instrument->programsJson (); });
			say ("{\"event\":\"programs\",\"part\":" + quote (m["part"].str ()) + ",\"programs\":" + (j.empty () ? std::string ("null") : j) + "}");
		}
		else if (cmd == "edit")
			edit (m["part"].str ());
		else if (cmd == "param")
		{
			// A parameter of the part's instrument, as its window would turn it (normalized 0–1).
			if (Plug* p = instrumentOf (m["part"].str ()))
				p->performEdit (static_cast<ParamID> (m["id"].num ()), m["value"].num ());
		}
		else if (cmd == "saveState")
		{
			save (m["part"].str ());
			say ("{\"event\":\"stateSaved\",\"part\":" + quote (m["part"].str ()) + ",\"state\":" + quote (utf8 (rigFolder / fs::u8path (fileName (m["part"].str ()) + ".component"))) + "}");
		}
		else if (cmd == "trace")
		{
			// (the tests': the part's loudest sample block by block, from now, for `blocks` blocks)
			const size_t blocks = static_cast<size_t> (m["blocks"].num (400));
			engine.with ([&] (auto& tracks) {
				for (auto& t : tracks)
					if (t->part == m["part"].str ())
					{
						t->trace.clear ();
						t->trace.reserve (blocks);
						t->traceWall.clear ();
						t->traceWall.reserve (blocks);
						t->traceOns.clear ();
						t->traceOns.reserve (64);
						t->traceEvents.clear ();
						t->traceEvents.reserve (4096);
						t->traceSteps.clear ();
						t->traceSteps.reserve (512);
						t->traceLeft = blocks;
					}
			});
		}
		else if (cmd == "traceGet")
		{
			std::string peaks, ons, wall, events, steps;
			engine.with ([&] (auto& tracks) {
				for (auto& t : tracks)
					if (t->part == m["part"].str ())
					{
						// What reached the instrument: [block, sample, kind (0 off, 1 on, 2 controller), channel, data1, data2].
						for (size_t i = 0; i < t->traceEvents.size (); ++i)
						{
							const auto& e = t->traceEvents[i];
							char b[80];
							std::snprintf (b, sizeof b, "%s[%zu,%d,%d,%d,%d,%d]", i ? "," : "", e.block, e.offset, e.kind, e.channel, e.data1, e.data2);
							events += b;
						}
						for (size_t i = 0; i < t->traceWall.size (); ++i)
						{
							char b[32];
							std::snprintf (b, sizeof b, "%s%.2f", i ? "," : "", t->traceWall[i] - t->traceWall[0]);
							wall += b;
						}
						for (size_t i = 0; i < t->trace.size (); ++i)
						{
							char b[24];
							std::snprintf (b, sizeof b, "%s%.5f", i ? "," : "", t->trace[i]);
							peaks += b;
						}
						// What the audition decided: [block, what, peak, the block before's].
						for (size_t i = 0; i < t->traceSteps.size (); ++i)
						{
							const auto& s = t->traceSteps[i];
							char b[80];
							std::snprintf (b, sizeof b, "%s[%zu,%d,%.5f,%.5f]", i ? "," : "", s.block, s.what, s.peak, s.before);
							steps += b;
						}
						for (size_t i = 0; i < t->traceOns.size (); ++i)
							ons += std::string (i ? "," : "") + "[" + std::to_string (t->traceOns[i].first) + "," + std::to_string (t->traceOns[i].second) + "]";
					}
			});
			char head[96];
			std::snprintf (head, sizeof head, "{\"event\":\"trace\",\"blockMs\":%.4f,\"heldOff\":%d,", 1000.0 * Engine::Block / engine.sampleRate (), engine.heldOff ());
			say (std::string (head) + "\"peaks\":[" + peaks + "],\"ons\":[" + ons + "],\"wall\":[" + wall + "],\"events\":[" + events + "],\"steps\":[" + steps + "]}");
		}
		else if (cmd == "scanStep")
			scanStep (m["part"].str (), m["ms"].num (10000), !(m["down"].isBool () && !m["down"].boolean));
		else if (cmd == "scanArm")
			scanArm (m["part"].str (), m["on"].isBool () && m["on"].boolean);
		else if (cmd == "scanReady")
			scanReady (m["part"].str ());
		else if (cmd == "closeEditor")
		{
			// (as its close box: a test's)
			if (auto it = editors.find (m["part"].str ()); it != editors.end () && it->second->hwnd)
				PostMessageW (it->second->hwnd, WM_CLOSE, 0, 0);
		}
		else if (cmd == "scan")
			scan ();
		else if (cmd == "save")
		{
			saveAll ();
			say ("{\"event\":\"saved\"}");
		}
		else if (cmd == "quit")
			PostQuitMessage (0);
		else
			error ("no such command: " + cmd);
	}

private:
	// The song's map and parts: the transport's map; a track for each part (Suonatore in it, told the part), the ones
	// gone taken away; the mutes as the score says.
	void song (const Value& m)
	{
		std::vector<TempoPoint> tempo;
		for (auto& p : m["tempo"].array)
			tempo.push_back ({p.at (0).num (), p.at (1).num (120)});
		std::vector<MeterPoint> meters;
		for (auto& p : m["meters"].array)
			meters.push_back ({p.at (0).num (), static_cast<int> (p.at (1).num (4)), static_cast<int> (p.at (2).num (4))});
		engine.transport.setMap (tempo, meters, m["end"].num ());
		if (!m["parts"].isArray ())
			return;
		// Each track (an instrument's, a voice's `NAME (voice)`) with its strip as the score's mix has it; the score's own.
		std::vector<std::pair<std::string, bool>> parts;
		std::map<std::string, std::pair<float, float>> gains;
		std::map<std::string, int> channels;
		for (auto& p : m["parts"].array)
		{
			parts.push_back ({p["name"].str (), p["muted"].isBool () && p["muted"].boolean});
			gains[p["name"].str ()] = Engine::stripGains (p["volume"].num (0), p["pan"].num (0));
			channels[p["name"].str ()] = std::clamp (static_cast<int> (p["channel"].num (0)), 0, 15);
		}
		engine.setMaster (m["master"]["volume"].num (0), m["master"]["pan"].num (0));
		// New parts' Suonatore made here, off the device's thread.
		std::map<std::string, std::unique_ptr<Track>> made;
		std::vector<std::string> have;
		engine.with ([&] (auto& tracks) { for (auto& t : tracks) have.push_back (t->part); });
		for (auto& [name, muted] : parts)
		{
			if (std::find (have.begin (), have.end (), name) != have.end ())
				continue;
			auto t = std::make_unique<Track> ();
			t->part = name;
			std::string why;
			t->suonatore = Plug::load (suonatorePath, {}, engine.sampleRate (), Engine::Block, why);
			if (!t->suonatore)
			{
				error ("Suonatore could not be loaded for " + name + ": " + why);
				continue;
			}
			// (its own sound font until an instrument comes: assign turns it off)
			const std::string state = "{\"suonatore\":1,\"path\":" + quote (lys) + ",\"score\":" + quote (score) + ",\"part\":" + quote (name) +
			                          ",\"sound\":true}";
			t->suonatore->setState (state, {});
			made[name] = std::move (t);
		}
		// A part gone from the song is kept, silent: a part all rests is not in it (2026-12-01, the E2E), nor one typed
		// half-way — taken away, its instrument went with the sound chosen in its window.
		engine.with ([&] (std::vector<std::unique_ptr<Track>>& tracks) {
			std::vector<std::unique_ptr<Track>> next;
			for (auto& [name, muted] : parts)
			{
				auto it = std::find_if (tracks.begin (), tracks.end (), [&] (auto& t) { return t && t->part == name; });
				if (it != tracks.end ())
					next.push_back (std::move (*it));
				else if (made.count (name))
					next.push_back (std::move (made[name]));
				else
					continue;
				next.back ()->muted = muted;
				next.back ()->channel = channels[name];
				std::tie (next.back ()->gainL, next.back ()->gainR) = gains[name];
			}
			for (auto& t : tracks)
				if (t)
				{
					t->muted = true;
					next.push_back (std::move (t));
				}
			tracks = std::move (next);
		});
		// (the instruments: the parts' `sound`s, told by VS Code — assign)
	}

	/** The .lys and its score (opened again: another score of it — Lily#'s request 6, 2026-12-02, the score the preview shows:
	 *  each track there already told it, its Suonatore saying hello anew for it, the sound font off where an instrument plays). */
	void open (const Value& m)
	{
		const bool again = !lys.empty ();
		const bool otherScore = again && (m["lys"].str () != lys || m["score"].str () != score);
		lys = m["lys"].str ();
		score = m["score"].str ();
		rigFolder = fs::u8path (m["rig"].str ());
		readRig ();
		if (otherScore)
		{
			std::vector<std::pair<Track*, bool>> have;
			engine.with ([&] (auto& tracks) { for (auto& t : tracks) have.push_back ({t.get (), t->instrument != nullptr}); });
			for (auto& [t, played] : have)
				t->suonatore->setState ("{\"suonatore\":1,\"path\":" + quote (lys) + ",\"score\":" + quote (score) + ",\"part\":" + quote (t->part) +
				                            ",\"sound\":" + (played ? "false" : "true") + "}",
				                        {});
		}
		song (m);
		char line[160];
		std::snprintf (line, sizeof line, "{\"event\":\"opened\",\"parts\":%zu}", m["parts"].array.size ());
		say (line);
	}

	/** The part's instrument, while the main thread holds it (the device's thread only reads the pointer). */
	Plug* instrumentOf (const std::string& part)
	{
		Plug* p = nullptr;
		engine.with ([&] (auto& tracks) { for (auto& t : tracks) if (t->part == part) p = t->instrument.get (); });
		return p;
	}

	// The part's instrument and sound (owner's decisions 2026-12-01: the text's `sound "PLUGIN/SOUND"`). An empty path:
	// none — the part back on Suonatore's sound font. The same instrument as now: kept, only its sound changes (a step
	// through its sounds loads no plugin). A new one: the rig's state when the rig kept one for this very sound (what was
	// turned in its window since), else the preset. `show`: its window opened.
	void assign (const std::string& part, const std::string& path, const std::string& uid, const std::string& sound, const std::string& preset,
	             const std::string& presetName, bool show)
	{
		const auto t0 = std::chrono::steady_clock::now ();
		double instrumentMs = 0, searchMs = 0, readMs = 0, presetMs = 0;
		Plug* current = instrumentOf (part);
		if (current && (path.empty () || current->path () != path || (!uid.empty () && current->uid () != uid)))
			current = nullptr;
		std::unique_ptr<Plug> next;
		if (!path.empty () && !current)
		{
			std::string why;
			next = Plug::load (path, uid, engine.sampleRate (), Engine::Block, why);
			instrumentMs = std::chrono::duration<double, std::milli> (std::chrono::steady_clock::now () - t0).count ();
			if (!next)
			{
				error (part + ": " + why);
				return;
			}
		}
		bool restored = false;
		bool handing = false;   // (said in `loaded`: given while the score plays, handed over as it answers — Track::handing)
		std::string problem;   // (said in `loaded`: the instrument is there, its sound is not)
		if (Plug* target = current ? current : next.get ())
		{
			auto it = rig.find (part);
			if (next && it != rig.end () && it->second.path == path && it->second.sound == sound)
			{
				std::string a, b;
				if (readFile (rigFolder / fs::u8path (fileName (part) + ".component"), a))
				{
					readFile (rigFolder / fs::u8path (fileName (part) + ".controller"), b);
					target->setState (a, b);
					restored = true;
				}
			}
			// The sound by its name (the text's `sound "PLUGIN/SOUND"`): the preset of that name among the instrument's.
			std::string file = preset;
			const auto searchFrom = std::chrono::steady_clock::now ();
			if (!restored && file.empty () && !presetName.empty ())
			{
				for (auto& s : presetsOf (target->presetClass ()))
					if (_stricmp (s.name.c_str (), presetName.c_str ()) == 0)
						file = s.file;
				if (file.empty ())
					problem = target->name () + " has no saved sound \"" + presetName + "\"";
			}
			const auto readFrom = std::chrono::steady_clock::now ();
			searchMs = std::chrono::duration<double, std::milli> (readFrom - searchFrom).count ();
			if (!restored && !file.empty ())
			{
				std::string bytes;
				const bool read = readFile (fs::u8path (file), bytes);
				const auto loadFrom = std::chrono::steady_clock::now ();
				readMs = std::chrono::duration<double, std::milli> (loadFrom - readFrom).count ();
				if (!read || !target->loadPreset (bytes))
					problem = "the sound " + file + " could not be read";
				presetMs = std::chrono::duration<double, std::milli> (std::chrono::steady_clock::now () - loadFrom).count ();
			}
		}
		if (!current)
		{
			closeEditor (part);
			std::unique_ptr<Plug> old;
			bool found = false;
			// (the score playing: handed over as it answers, Suonatore's sound font heard meanwhile — Track::handing)
			const bool playing = engine.transport.isPlaying ();
			handing = playing;
			engine.with ([&] (auto& tracks) {
				for (auto& t : tracks)
					if (t->part == part)
					{
						found = true;
						old = std::move (t->instrument);
						t->instrument = std::move (next);
						t->sounding = {};
						t->channelsUsed = 0;
						t->handing = t->instrument && playing;
						t->handedOffs = false;
						t->handSpent = 0;
						t->suonatore->performEdit (SoundParam, t->instrument && !playing ? 0.0 : 1.0);
					}
			});
			if (!found)
			{
				error ("no part " + part);
				return;
			}
			old.reset ();
		}
		// (the controllers the part was handed, again: the sound read anew set its own — Track::ccLast)
		engine.with ([&] (auto& tracks) { for (auto& t : tracks) if (t->part == part) t->ccsAgainS = Track::CcsAgainS; });
		std::string name;
		if (Plug* now = instrumentOf (part))
		{
			name = now->name ();
			rig[part] = {now->path (), now->uid (), name, sound};
		}
		else
			rig.erase (part);
		writeRig ();
		const double ms = std::chrono::duration<double, std::milli> (std::chrono::steady_clock::now () - t0).count ();
		// (and its parts: the instrument loaded, the sound looked for by its name, its file read, the instrument given it)
		char line[160];
		std::snprintf (line, sizeof line, "%.0f,\"instrumentMs\":%.0f,\"searchMs\":%.0f,\"readMs\":%.0f,\"presetMs\":%.0f", ms, instrumentMs, searchMs, readMs, presetMs);
		say ("{\"event\":\"loaded\",\"part\":" + quote (part) + ",\"name\":" + quote (name) + ",\"sound\":" + quote (sound) + ",\"ms\":" + line +
		     ",\"kept\":" + (current ? "true" : "false") + ",\"restored\":" + (restored ? "true" : "false") + ",\"handing\":" + (handing && !name.empty () ? "true" : "false") +
		     ",\"problem\":" + quote (problem) + "}");
		if (show && !path.empty ())
			edit (part);
	}

	// The part's keys moved on their way to its instrument (Track::shift — VS Code knows its sound's octave); the notes it
	// sounds let go when it changes (their ends would go to other keys).
	void shift (const std::string& part, int semitones)
	{
		semitones = std::clamp (semitones, -48, 48);
		engine.with ([&] (auto& tracks) {
			for (auto& t : tracks)
				if (t->part == part && t->shift != semitones)
				{
					t->shift = semitones;
					t->handedOffs = true;
				}
		});
	}

	// The part's saved sounds: the .vstpresets of its instrument's class.
	void presets (const std::string& part)
	{
		Plug* p = instrumentOf (part);
		std::string list;
		if (p)
			for (auto& s : presetsOf (p->presetClass ()))
				list += std::string (list.empty () ? "" : ",") + "{\"name\":" + quote (s.name) + ",\"file\":" + quote (s.file) + "}";
		say ("{\"event\":\"presets\",\"part\":" + quote (part) + ",\"instrument\":" + quote (p ? p->name () : std::string ()) + ",\"list\":[" + list + "]}");
	}

	// The part's instrument as it now is, as a sound of that name (a .vstpreset where VST3 keeps the user's: Cubase and
	// REAPER list it too); the rig keeps it as that sound.
	// `heard` (owner's decision 2026-12-01): a sound only heard in the window — into the plugin's Heard folder, where it
	// is easily told apart and cleared, and only when no sound of that name is saved yet; the rig and the text untouched.
	// Else a sound chosen: the plugin's own folder, and the Heard copy of that name gone (one sound, one file).
	void savePreset (const std::string& part, const std::string& name, bool heard = false)
	{
		Plug* p = instrumentOf (part);
		if (heard && p)
			for (auto& s : presetsOf (p->presetClass ()))
				if (_stricmp (s.name.c_str (), name.c_str ()) == 0)
				{
					say ("{\"event\":\"presetSaved\",\"part\":" + quote (part) + ",\"heard\":true,\"skipped\":true,\"file\":" + quote (s.file) + "}");
					return;
				}
		std::string bytes;
		if (!p || !p->savePreset (bytes))
		{
			error (part + ": " + (p ? "its sound could not be saved" : "no instrument"));
			return;
		}
		const fs::path folder = fs::u8path (presetFolder (p->vendor (), p->name ()));
		const fs::path file = (heard ? folder / "Heard" : folder) / fs::u8path (fileName (name) + ".vstpreset");
		if (!writeFile (file, bytes))
		{
			error ("the sound could not be written: " + utf8 (file));
			return;
		}
		if (heard)
		{
			say ("{\"event\":\"presetSaved\",\"part\":" + quote (part) + ",\"heard\":true,\"skipped\":false,\"file\":" + quote (utf8 (file)) + "}");
			return;
		}
		std::error_code ec;
		fs::remove (folder / "Heard" / fs::u8path (fileName (name) + ".vstpreset"), ec);
		const std::string sound = p->name () + "/" + name;
		rig[part] = {p->path (), p->uid (), p->name (), sound};
		writeRig ();
		save (part);
		say ("{\"event\":\"presetSaved\",\"part\":" + quote (part) + ",\"sound\":" + quote (sound) + ",\"file\":" + quote (utf8 (file)) + "}");
	}

	void edit (const std::string& part)
	{
		if (auto it = editors.find (part); it != editors.end () && it->second->hwnd)
		{
			bringForward (it->second->hwnd);
			return;
		}
		IPtr<IPlugView> view;
		std::string name;
		engine.with ([&] (auto& tracks) {
			for (auto& t : tracks)
				if (t->part == part && t->instrument)
				{
					view = owned (t->instrument->createView ());
					name = t->instrument->name ();
				}
		});
		if (!view)
		{
			error (part + ": no instrument with a window");
			return;
		}
		if (view->isPlatformTypeSupported (kPlatformTypeHWND) != kResultTrue)
		{
			error (part + ": its window is not a Windows one");
			return;
		}
		auto e = std::make_unique<Editor> ();
		e->part = part;
		e->view = view;
		e->closed = [this] (Editor* ed) {
			// (the sound chosen in the window: kept at once, and VS Code told — it reads the sound's name from the state)
			const std::string part = ed->part;
			save (part);
			editors.erase (part);
			say ("{\"event\":\"editorClosed\",\"part\":" + quote (part) + ",\"state\":" + quote (utf8 (rigFolder / fs::u8path (fileName (part) + ".component"))) + "}");
		};
		// The sounds heard in it: the state looked at every TickMs; changed, it is written beside the rig's and VS Code told
		// (it reads the sound's name, and keeps a sound not kept yet: savePreset heard).
		e->tick = [this] (Editor* ed) {
			// (the part of the window the keyboard is in, kept for scanStep: the window may be in the back by then)
			if (HWND f = GetFocus (); f && IsChild (ed->hwnd, f))
				ed->focus = f;
			Plug* p = instrumentOf (ed->part);
			std::string a, b;
			if (!p || !p->getState (a, b))
				return;
			const size_t h = std::hash<std::string> {} (a);
			const bool changed = ed->lastState != 0 && h != ed->lastState;
			ed->lastState = h;
			if (!changed)
				return;
			const fs::path file = rigFolder / fs::u8path (fileName (ed->part) + ".heard");
			if (writeFile (file, a))
				say ("{\"event\":\"stateChanged\",\"part\":" + quote (ed->part) + ",\"state\":" + quote (utf8 (file)) + "}");
		};
		// Armed for the scan: the owner's clicks in the window, rested, with the window in front — the start (`scanArmed`); the
		// keyboard where the click put it.
		e->armTick = [this] (Editor* ed) {
			if (!ed->armClickAt || GetTickCount64 () - ed->armClickAt < Editor::ArmQuietMs || !inFront (ed))
				return;
			if (HWND f = GetFocus (); f && IsChild (ed->hwnd, f))
				ed->focus = f;
			ed->arm (false);
			say ("{\"event\":\"scanArmed\",\"part\":" + quote (ed->part) + "}");
		};
		// After scanStep's keys: the state looked at until it changes (the next sound loaded) or the time is up (the list's end).
		e->scanTick = [this] (Editor* ed) {
			if (!ed->enterSent)
			{
				if (GetTickCount64 () < ed->enterAt)
					return;
				ed->enterSent = true;
				if (!inFront (ed))
				{
					// (left for another window between the keys: no Enter where it would land elsewhere)
					KillTimer (ed->hwnd, 2);
					say ("{\"event\":\"scanStepped\",\"part\":" + quote (ed->part) + ",\"changed\":false,\"notInFront\":true}");
					return;
				}
				ed->keysTo.pop_back ();
				ed->keysTo += ",\"focusAtEnter\":" + quote (windowName (GetFocus ())) + "}";
				sendKey (VK_RETURN);
				return;
			}
			Plug* p = instrumentOf (ed->part);
			std::string a, b;
			const bool read = p && p->getState (a, b);
			const size_t h = read ? std::hash<std::string> {} (a) : 0;
			const ULONGLONG now = GetTickCount64 ();
			if (read && h != ed->scanFrom && h != ed->scanSeen)
			{
				ed->scanSeen = h;   // (changed again: rest from now)
				ed->scanSeenAt = now;
			}
			const bool moved = read && h != ed->scanFrom;
			if (moved && (now - ed->scanSeenAt >= Editor::SettleMs || now > ed->scanUntil))
			{
				KillTimer (ed->hwnd, 2);
				ed->lastState = h;   // (the tick's own look finds nothing new: this one is told here)
				const fs::path file = rigFolder / fs::u8path (fileName (ed->part) + ".heard");
				writeFile (file, a);
				say ("{\"event\":\"scanStepped\",\"part\":" + quote (ed->part) + ",\"changed\":true,\"state\":" + quote (utf8 (file)) + ",\"keysTo\":" + ed->keysTo + "}");
			}
			else if (!moved && now > ed->scanUntil)
			{
				KillTimer (ed->hwnd, 2);
				say ("{\"event\":\"scanStepped\",\"part\":" + quote (ed->part) + ",\"changed\":false,\"keysTo\":" + ed->keysTo + "}");
			}
		};
		const DWORD style = view->canResize () == kResultTrue ? WS_OVERLAPPEDWINDOW : (WS_OVERLAPPED | WS_CAPTION | WS_SYSMENU | WS_MINIMIZEBOX);
		const std::wstring title = wide (part + " — " + name + " (Suonatore)");
		e->hwnd = CreateWindowExW (0, L"SuonatoreEditor", title.c_str (), style, CW_USEDEFAULT, CW_USEDEFAULT, 400, 300,
		                           nullptr, nullptr, GetModuleHandleW (nullptr), nullptr);
		// The screen's scale told first (the host is DPI-aware: a view drawn at 100% on a 150% screen was cut off, 2026-12-01),
		// then the view's size in it.
		const UINT dpi = GetDpiForWindow (e->hwnd);
		if (auto scale = U::cast<IPlugViewContentScaleSupport> (view))
			scale->setContentScaleFactor (dpi / 96.f);
		ViewRect size {};
		view->getSize (&size);
		RECT rc {0, 0, std::max (size.getWidth (), 200), std::max (size.getHeight (), 100)};
		AdjustWindowRectExForDpi (&rc, style, FALSE, 0, dpi);
		SetWindowPos (e->hwnd, nullptr, 0, 0, rc.right - rc.left, rc.bottom - rc.top, SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE);
		SetWindowLongPtrW (e->hwnd, GWLP_USERDATA, reinterpret_cast<LONG_PTR> (e.get ()));
		view->setFrame (e.get ());
		if (view->attached (e->hwnd, kPlatformTypeHWND) != kResultTrue)
		{
			view->setFrame (nullptr);
			DestroyWindow (e->hwnd);
			error (part + ": its window could not be opened");
			return;
		}
		ShowWindow (e->hwnd, SW_SHOWNORMAL);
		bringForward (e->hwnd);
		SetTimer (e->hwnd, 1, Editor::TickMs, nullptr);
		editors[part] = std::move (e);
	}

	/** The next sound of the list in the part's window (owner's request 2026-12-01): Down, then Enter, typed as the keyboard
	 *  types them, to where the owner clicked the list; answered by `scanStepped` — changed (the state, the next sound loaded)
	 *  or not within `ms` (the list's end, or a sound that would not load), or `notInFront` (the window is not the one in front:
	 *  no key sent, as it would land in another).
	 *  (Typed, not posted: Groove Agent SE took the posted Down and not the posted Enter, and loaded no kit — typed by the owner's
	 *  hand, both worked; owner's report 2026-12-02. HALion took both either way.)
	 *  Not `down`: Enter alone — the scan's first step, loading the row the owner clicked (a single click chose it only). */
	void scanStep (const std::string& part, double ms, bool down = true)
	{
		auto it = editors.find (part);
		Plug* p = instrumentOf (part);
		if (it == editors.end () || !it->second->hwnd || !p)
		{
			error (part + ": its window is not open");
			return;
		}
		Editor* ed = it->second.get ();
		if (HWND f = GetFocus (); f && IsChild (ed->hwnd, f))
			ed->focus = f;
		if (!ed->focus || !IsWindow (ed->focus))
		{
			error (part + ": click the list of sounds in its window first");
			return;
		}
		if (!inFront (ed))
			bringForward (ed->hwnd);
		if (!inFront (ed))
		{
			say ("{\"event\":\"scanStepped\",\"part\":" + quote (part) + ",\"changed\":false,\"notInFront\":true}");
			return;
		}
		const std::string before = windowName (GetFocus ());
		if (GetFocus () != ed->focus)
			SetFocus (ed->focus);   // (the list the owner clicked: the window back in front gives the keyboard to itself)
		// Where the keys go, told with the step's answer (owner's report 2026-12-02: typed into Groove Agent SE in front, they
		// changed nothing — the window the keyboard is in is what to know).
		ed->keysTo = "{\"focusBefore\":" + quote (before) + ",\"focus\":" + quote (windowName (GetFocus ())) + ",\"clicked\":"
			+ quote (windowName (ed->focus)) + ",\"front\":" + quote (windowName (GetForegroundWindow ())) + "}";
		std::string a, b;
		ed->scanFrom = p->getState (a, b) ? std::hash<std::string> {} (a) : 0;
		ed->scanSeen = 0;
		if (down)
			sendKey (VK_DOWN);
		ed->enterAt = GetTickCount64 () + (down ? Editor::EnterAfterMs : 0);
		ed->enterSent = false;
		ed->scanUntil = ed->enterAt + static_cast<ULONGLONG> (std::max (500.0, ms));
		SetTimer (ed->hwnd, 2, Editor::ScanTickMs, nullptr);
	}

	/** Armed (`on`) for the scan's start, or no more: the owner's click on the list (Editor::arm, Editor::armTick → `scanArmed`).
	 *  Armed, the window is brought forward. */
	void scanArm (const std::string& part, bool on)
	{
		auto it = editors.find (part);
		if (it == editors.end () || !it->second->hwnd)
		{
			if (on)
				error (part + ": its window is not open");
			return;
		}
		it->second->arm (on);
		if (on)
			bringForward (it->second->hwnd);
	}

	/** The state as it now is, written beside the rig's, if the owner has clicked in the window (where Down and Enter go):
	 *  answered by `scanReady` — the first sound of a scan whose first Enter loaded nothing new (the row was loaded already:
	 *  Groove Agent SE's kit loaded again changes no state, owner's report 2026-12-02). */
	void scanReady (const std::string& part)
	{
		auto it = editors.find (part);
		Plug* p = instrumentOf (part);
		if (it == editors.end () || !it->second->hwnd || !p)
		{
			error (part + ": its window is not open");
			return;
		}
		Editor* ed = it->second.get ();
		if (HWND f = GetFocus (); f && IsChild (ed->hwnd, f))
			ed->focus = f;
		std::string a, b;
		if (!ed->focus || !IsWindow (ed->focus) || !p->getState (a, b))
		{
			say ("{\"event\":\"scanReady\",\"part\":" + quote (part) + ",\"ready\":false}");
			return;
		}
		ed->lastState = std::hash<std::string> {} (a);   // (told here: the tick's own look finds nothing new)
		const fs::path file = rigFolder / fs::u8path (fileName (part) + ".heard");
		writeFile (file, a);
		say ("{\"event\":\"scanReady\",\"part\":" + quote (part) + ",\"ready\":true,\"state\":" + quote (utf8 (file)) + "}");
	}

	/** A window as the log names it: its class, its handle, and whether it is the editor's frame or a part of the plugin's. */
	static std::string windowName (HWND w)
	{
		if (!w)
			return "none";
		wchar_t cls[128] {};
		GetClassNameW (w, cls, 128);
		char handle[32];
		std::snprintf (handle, sizeof handle, " %p", static_cast<void*> (w));
		return utf8 (fs::path (cls)) + handle;
	}

	/** The part's window is the one in front (it, or a window it owns): where typed keys go. */
	static bool inFront (const Editor* ed)
	{
		HWND f = GetForegroundWindow ();
		return f && (f == ed->hwnd || GetAncestor (f, GA_ROOTOWNER) == ed->hwnd);
	}

	/** A key pressed and let go, typed as the keyboard types it (to the window in front: inFront is asked first). */
	static void sendKey (WORD vk)
	{
		INPUT in[2] {};
		in[0].type = INPUT_KEYBOARD;
		in[0].ki.wVk = vk;
		in[0].ki.wScan = static_cast<WORD> (MapVirtualKeyW (vk, MAPVK_VK_TO_VSC));
		in[0].ki.dwFlags = vk == VK_DOWN ? KEYEVENTF_EXTENDEDKEY : 0;
		in[1] = in[0];
		in[1].ki.dwFlags |= KEYEVENTF_KEYUP;
		SendInput (2, in, sizeof (INPUT));
	}

	static void bringForward (HWND hwnd)
	{
		// (Windows lets a process in the back raise no window of its own: on top for a moment, then not)
		ShowWindow (hwnd, IsIconic (hwnd) ? SW_RESTORE : SW_SHOW);
		SetWindowPos (hwnd, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE);
		SetWindowPos (hwnd, HWND_NOTOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE);
		SetForegroundWindow (hwnd);
	}

	void closeEditor (const std::string& part)
	{
		auto it = editors.find (part);
		if (it == editors.end ())
			return;
		auto e = std::move (it->second);
		editors.erase (it);
		e->closed = nullptr;
		e->detach ();
		if (e->hwnd)
		{
			SetWindowLongPtrW (e->hwnd, GWLP_USERDATA, 0);
			DestroyWindow (e->hwnd);
		}
	}

	// The loudest sample since the last ask: the mix's and each part's (dBFS), whether it plays, and where; the blocks held off.
	void level ()
	{
		auto db = [] (float x) { char b[32]; std::snprintf (b, sizeof b, "%.1f", 20 * std::log10 (x + 1e-9f)); return std::string (b); };
		std::string parts;
		engine.with ([&] (auto& tracks) {
			for (auto& t : tracks)
				parts += std::string (parts.empty () ? "" : ",") + quote (t->part) + ":{\"db\":" + db (t->peak.exchange (0)) + ",\"instrument\":" +
				         quote (t->instrument ? t->instrument->name () : std::string ()) + ",\"muted\":" + (t->muted ? "true" : "false") +
				         ",\"handing\":" + (t->handing ? "true" : "false") + "}";
		});
		say ("{\"event\":\"level\",\"db\":" + db (engine.takePeak ()) + ",\"playing\":" + (engine.transport.isPlaying () ? "true" : "false") +
		     ",\"heldOff\":" + std::to_string (engine.heldOff ()) + ",\"parts\":{" + parts + "}}");
	}

	// The mix into a WAV (Lily#'s MP4 with the parts' VST3 sounds — VS Code's DawPlayer.capture): played from quarter 0 to
	// `to` and recorded as it plays (Engine::recorder), drained and written as VS Code asks how it goes (`recordState`, a few
	// times a second: the ring holds 40 s). A stop or a jump before the end (Stop, Play, the score clicked) fails it.
	suonatore::WavWriter recordFile;
	std::vector<float> recordChunk;

	void record (const std::string& file, double to)
	{
		const auto s = engine.recorder.state ();
		if (s == suonatore::Recorder::State::Waiting || s == suonatore::Recorder::State::Recording)
		{
			error ("already recording");
			return;
		}
		engine.recorder.reset ();
		if (!recordFile.open (file, engine.sampleRate ()))
		{
			say ("{\"event\":\"record\",\"state\":\"failed\",\"q\":0,\"why\":\"file\"}");
			return;
		}
		engine.recorder.arm (0, to);
		engine.transport.play (0, to, false);
		engine.letGoAll ();
		say ("{\"event\":\"record\",\"state\":\"waiting\",\"q\":0}");
	}

	void recordState ()
	{
		using State = suonatore::Recorder::State;
		recordChunk.clear ();
		const size_t got = engine.recorder.drain (recordChunk);
		if (recordFile.isOpen () && got > 0)
			recordFile.write (recordChunk, got);
		const State s = engine.recorder.state ();
		char q[32];
		std::snprintf (q, sizeof q, "%.4f", engine.recorder.at ());
		std::string state = s == State::Waiting ? "waiting" : s == State::Recording ? "recording" : s == State::Done ? "done" : s == State::Failed ? "failed" : "idle";
		std::string why;
		if (s == State::Done)
		{
			recordChunk.clear ();
			if (const size_t last = engine.recorder.drain (recordChunk); last > 0 && recordFile.isOpen ())
				recordFile.write (recordChunk, last);
			if (recordFile.isOpen () && !recordFile.close ())
			{
				state = "failed";
				why = "file";
			}
			engine.recorder.reset ();
		}
		else if (s == State::Failed)
		{
			why = suonatore::whyText (engine.recorder.why ());
			if (recordFile.isOpen ())
				recordFile.discard ();
			engine.recorder.reset ();
		}
		say ("{\"event\":\"record\",\"state\":\"" + state + "\",\"q\":" + q + (why.empty () ? std::string () : ",\"why\":" + quote (why)) + "}");
	}

	void scan ()
	{
		std::vector<std::string> problems;
		const auto t0 = std::chrono::steady_clock::now ();
		const auto list = scanInstruments (problems);
		const double ms = std::chrono::duration<double, std::milli> (std::chrono::steady_clock::now () - t0).count ();
		std::string s = "{\"event\":\"instruments\",\"list\":[";
		for (size_t i = 0; i < list.size (); ++i)
			s += std::string (i ? "," : "") + "{\"path\":" + quote (list[i].path) + ",\"uid\":" + quote (list[i].uid) + ",\"name\":" + quote (list[i].name) +
			     ",\"vendor\":" + quote (list[i].vendor) + ",\"categories\":" + quote (list[i].categories) + "}";
		s += "],\"problems\":[";
		for (size_t i = 0; i < problems.size (); ++i)
			s += std::string (i ? "," : "") + quote (problems[i]);
		char tail[48];
		std::snprintf (tail, sizeof tail, "],\"ms\":%.0f}", ms);
		say (s + tail);
	}

	// The rig (§2): which instrument each part plays, and each one's state beside it.
	struct RigPart
	{
		std::string path, uid, name, sound;   // sound: the `sound` its state is of
	};
	std::map<std::string, RigPart> rig;

	// The parts' stems (an `--offline` host: Lily#'s renderStems with the parts' VST3 sounds — owner's request 2026-12-13,
	// host-design.md §4.9): each part named, played from quarter 0 to the song's end and `tailS` on, its own sound into
	// dir/PART.wav (Track::stem — no strip, mute, score line or limiter). First each part's Suonatore told its notes by VS Code
	// (its state's `snapshot`: a stem rendered before would be silent), and each instrument heard to answer, paced as a sound
	// card would (a sampler reads its sound's samples as it is played at first; HALion finishes on this thread's messages). Then
	// as fast as it goes. `realtime`: paced all the way (to compare).
	void pumpWhileRendering ()
	{
		MSG msg;
		while (PeekMessageW (&msg, nullptr, 0, 0, PM_REMOVE))
		{
			if (msg.message == WM_COMMANDS)
				continue;   // (the commands come after: commandsProc's loop takes them when this one returns)
			if (msg.message == WM_QUIT)
			{
				renderCancelled.store (true);
				PostQuitMessage (static_cast<int> (msg.wParam));
				return;
			}
			TranslateMessage (&msg);
			DispatchMessageW (&msg);
		}
	}
	void waitRendering (std::chrono::steady_clock::time_point until)
	{
		for (;;)
		{
			pumpWhileRendering ();
			const auto now = std::chrono::steady_clock::now ();
			if (now >= until || renderCancelled.load ())
				return;
			const auto ms = std::chrono::duration_cast<std::chrono::milliseconds> (until - now).count ();
			MsgWaitForMultipleObjects (0, nullptr, FALSE, static_cast<DWORD> (std::max<long long> (1, ms)), QS_ALLINPUT);
		}
	}

	static constexpr double PartToldS = 20;     // how long each part's Suonatore is waited for, to be told its notes
	static constexpr double WarmUpS = 12;       // how long the instruments are listened to, to answer
	static constexpr double SettleS = 0.5;      // the warm-up's notes rung out and all sounds off

	void render (const Value& m)
	{
		const auto t0 = std::chrono::steady_clock::now ();
		renderCancelled.store (false);
		const fs::path dir = fs::u8path (m["dir"].str ());
		const double tailS = m["tailS"].isNumber () ? std::max (0.0, m["tailS"].number) : 2.0;
		const bool realtime = m["realtime"].isBool () && m["realtime"].boolean;
		std::map<std::string, std::string> failed;
		struct Stem
		{
			Track* track;
			std::string part, file;
			std::unique_ptr<suonatore::WavWriter> wav;
		};
		std::vector<Stem> stems;
		std::error_code ec;
		fs::create_directories (dir, ec);
		for (auto& p : m["parts"].array)
		{
			const std::string name = p.str ();
			Track* t = nullptr;
			engine.with ([&] (auto& tracks) { for (auto& x : tracks) if (x->part == name) t = x.get (); });
			if (!t)
				failed[name] = "the score has no part " + name + " in Suonatore Host";
			else if (!t->instrument)
				failed[name] = name + " has no VST3 instrument in Suonatore Host";
			else
				stems.push_back ({t, name, utf8 (dir / fs::u8path (fileName (name) + ".wav")), nullptr});
		}
		std::vector<float> out (2 * static_cast<size_t> (Engine::Block));
		auto finish = [&] (const std::string& state) {
			std::string files, why;
			for (auto& s : stems)
				if (s.wav)
					files += std::string (files.empty () ? "" : ",") + quote (s.part) + ":" + quote (s.file);
			for (auto& [part, w] : failed)
				why += std::string (why.empty () ? "" : ",") + quote (part) + ":" + quote (w);
			const double ms = std::chrono::duration<double, std::milli> (std::chrono::steady_clock::now () - t0).count ();
			char tail[64];
			std::snprintf (tail, sizeof tail, ",\"ms\":%.0f}", ms);
			say ("{\"event\":\"rendered\",\"state\":\"" + state + "\",\"files\":{" + files + "},\"failed\":{" + why + "}" + tail);
		};

		// Each part's Suonatore told its notes (VS Code's hub sends them as it says hello: a moment, longer as Lily# compiles).
		say ("{\"event\":\"rendering\",\"stage\":\"waiting\"}");
		const auto toldBy = t0 + std::chrono::duration_cast<std::chrono::steady_clock::duration> (std::chrono::duration<double> (PartToldS));
		for (auto it = stems.begin (); it != stems.end ();)
		{
			bool told = false;
			while (!told && !renderCancelled.load ())
			{
				std::string a, b;
				Value v;
				told = it->track->suonatore->getState (a, b) && json::parse (a, v) && v["snapshot"].isObject ();
				if (told || std::chrono::steady_clock::now () >= toldBy)
					break;
				waitRendering (std::chrono::steady_clock::now () + std::chrono::milliseconds (50));
			}
			if (!told && !renderCancelled.load ())
			{
				failed[it->part] = "Suonatore was not told " + it->part + "'s notes by VS Code";
				it = stems.erase (it);
			}
			else
				++it;
		}
		if (renderCancelled.load ())
			return finish ("cancelled");

		// Each instrument heard to answer: a note struck unheard (the audition's own probe — Track::auditionReady), paced as a
		// sound card plays (a kit on its drums).
		for (auto& s : stems)
		{
			say ("{\"event\":\"rendering\",\"stage\":\"warming\",\"part\":" + quote (s.part) + "}");
			engine.with ([&] (auto&) {
				Track* t = s.track;
				if (t->channel == 9)
					t->audition = {{36, 0, 300}, {38, 0, 300}, {42, 0, 300}};
				else
					t->audition = {{48, 0, 300}};
				t->auditionNew = true;
				t->probeVelocity = 0.75f;
				t->steady = false;
			});
		}
		{
			const auto from = std::chrono::steady_clock::now ();
			double played = 0;
			std::map<std::string, bool> ready;
			for (;;)
			{
				engine.render (out.data (), Engine::Block);
				played += Engine::Block;
				bool all = true;
				for (auto& s : stems)
				{
					bool r = false;
					engine.with ([&] (auto&) { r = s.track->audition.empty (); });
					if (r && !ready[s.part])
					{
						ready[s.part] = true;
						say ("{\"event\":\"rendering\",\"stage\":\"warmed\",\"part\":" + quote (s.part) + "}");
					}
					all = all && r;
				}
				if (all || renderCancelled.load () || played / OfflineRate >= WarmUpS)
					break;
				waitRendering (from + std::chrono::duration_cast<std::chrono::steady_clock::duration> (std::chrono::duration<double> (played / OfflineRate)));
			}
			engine.letGoAll ();
			for (double settled = 0; settled < SettleS * OfflineRate && !renderCancelled.load (); settled += Engine::Block)
			{
				engine.render (out.data (), Engine::Block);
				played += Engine::Block;
				waitRendering (from + std::chrono::duration_cast<std::chrono::steady_clock::duration> (std::chrono::duration<double> (played / OfflineRate)));
			}
		}
		if (renderCancelled.load ())
			return finish ("cancelled");

		// The score from quarter 0 to its end and tailS on (at the end's tempo), each stem written as it plays.
		for (auto& s : stems)
		{
			s.wav = std::make_unique<suonatore::WavWriter> ();
			if (!s.wav->open (s.file, OfflineRate))
			{
				failed[s.part] = "the stem " + s.file + " could not be written";
				s.wav.reset ();
			}
		}
		const double end = engine.transport.end ();
		const double total = end + engine.transport.tempoAt (end) * tailS / 60.0;
		engine.with ([&] (auto&) { for (auto& s : stems) if (s.wav) s.track->stem = s.wav.get (); });
		engine.transport.play (0, total + 1, false);
		engine.letGoAll ();
		const auto from = std::chrono::steady_clock::now ();
		auto told = from;
		double played = 0;
		while (!renderCancelled.load () && engine.transport.isPlaying () && engine.transport.at () < total)
		{
			engine.render (out.data (), Engine::Block);
			played += Engine::Block;
			if (realtime)
				waitRendering (from + std::chrono::duration_cast<std::chrono::steady_clock::duration> (std::chrono::duration<double> (played / OfflineRate)));
			else if (static_cast<long long> (played / Engine::Block) % 32 == 0)
				pumpWhileRendering ();
			if (const auto now = std::chrono::steady_clock::now (); now - told >= std::chrono::milliseconds (250))
			{
				told = now;
				char line[128];
				std::snprintf (line, sizeof line, "{\"event\":\"rendering\",\"stage\":\"playing\",\"q\":%.3f,\"of\":%.3f}", engine.transport.at (), total);
				say (line);
			}
		}
		engine.with ([&] (auto&) { for (auto& s : stems) s.track->stem = nullptr; });
		engine.transport.stop ();
		engine.letGoAll ();
		engine.render (out.data (), Engine::Block);   // (the notes let go)
		const bool cancelled = renderCancelled.load ();
		for (auto& s : stems)
			if (s.wav)
			{
				if (cancelled)
				{
					s.wav->discard ();
					s.wav.reset ();
				}
				else if (!s.wav->close ())
				{
					failed[s.part] = "the stem " + s.file + " could not be written whole";
					s.wav.reset ();
				}
			}
		finish (cancelled ? "cancelled" : "done");
	}

	void readRig ()
	{
		rig.clear ();
		std::string text;
		Value v;
		if (!readFile (rigFolder / "rig.json", text) || !json::parse (text, v))
			return;
		for (auto& [part, p] : v["parts"].object)
			rig[part] = {p["plugin"].str (), p["uid"].str (), p["name"].str (), p["sound"].str ()};
	}

	void writeRig ()
	{
		if (rigFolder.empty ())
			return;
		std::string s = "{\n  \"suonatore\": 1,\n  \"parts\": {";
		bool first = true;
		for (auto& [part, p] : rig)
		{
			s += std::string (first ? "" : ",") + "\n    " + quote (part) + ": { \"plugin\": " + quote (p.path) + ", \"uid\": " + quote (p.uid) + ", \"name\": " + quote (p.name) + ", \"sound\": " + quote (p.sound) + " }";
			first = false;
		}
		s += "\n  }\n}\n";
		if (rig.empty () && !fs::exists (rigFolder))
			return;
		if (!writeFile (rigFolder / "rig.json", s))
			error ("the rig could not be written: " + utf8 (rigFolder / "rig.json"));
	}

	void save (const std::string& part)
	{
		std::string a, b;
		bool got = false;
		engine.with ([&] (auto& tracks) {
			for (auto& t : tracks)
				if (t->part == part && t->instrument)
					got = t->instrument->getState (a, b);
		});
		if (!got)
			return;
		writeFile (rigFolder / fs::u8path (fileName (part) + ".component"), a);
		writeFile (rigFolder / fs::u8path (fileName (part) + ".controller"), b);
		log ("saved " + part + "'s instrument (" + std::to_string (a.size () + b.size ()) + " bytes)");
	}

	void saveAll ()
	{
		if (rigFolder.empty ())
			return;
		for (auto& [part, p] : rig)
			save (part);
	}

	std::string suonatorePath;
	bool offline = false;
	static constexpr double OfflineRate = 48000;
	std::atomic<bool> renderCancelled {false};
	std::string lys, score;
	fs::path rigFolder;
	Device device;
	Engine engine;
	std::map<std::string, std::unique_ptr<Editor>> editors;
};

std::mutex queueLock;
std::deque<std::string> queue;
Host* theHost = nullptr;

// The commands' window (message-only): a thread's message would be lost in a modal loop (a window dragged, a
// plugin's dialog); a window's is not.
LRESULT CALLBACK commandsProc (HWND hwnd, UINT msg, WPARAM wp, LPARAM lp)
{
	if (msg != WM_COMMANDS)
		return DefWindowProcW (hwnd, msg, wp, lp);
	for (;;)
	{
		std::string line;
		{
			std::lock_guard<std::mutex> g (queueLock);
			if (queue.empty ())
				break;
			line = std::move (queue.front ());
			queue.pop_front ();
		}
		if (theHost)
			theHost->handle (line);
	}
	return 0;
}

} // namespace
} // namespace suonatore::host

using namespace suonatore::host;

int main (int argc, char** argv)
{
	// The arguments in UTF-8 (the path to Suonatore.vst3 may not be in the system's code page).
	int wargc = 0;
	LPWSTR* wargv = CommandLineToArgvW (GetCommandLineW (), &wargc);
	auto arg = [&] (int i) {
		const int n = WideCharToMultiByte (CP_UTF8, 0, wargv[i], -1, nullptr, 0, nullptr, nullptr);
		std::string s (static_cast<size_t> (n > 0 ? n - 1 : 0), '\0');
		WideCharToMultiByte (CP_UTF8, 0, wargv[i], -1, s.data (), n, nullptr, nullptr);
		return s;
	};
	(void) argc;
	(void) argv;
	if (wargc < 2)
	{
		std::fprintf (stderr, "usage: suonatore-host <path to Suonatore.vst3> [--offline]\n       suonatore-host --measure <instrument.vst3> <its class's uid, or \"\">  (the .vstpresets on stdin)\n");
		return 2;
	}
	const std::string suonatorePath = arg (1);
	const bool measuring = suonatorePath == "--measure" && wargc >= 4;
	const std::string measurePlugin = measuring ? arg (2) : std::string (), measureUid = measuring ? arg (3) : std::string ();
	// (`--offline`: no sound card; the parts' stems rendered as fast as they go — `render`)
	const bool offline = !measuring && wargc >= 3 && arg (2) == "--offline";
	LocalFree (wargv);

	SetProcessDpiAwarenessContext (DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
	OleInitialize (nullptr);
	static HostApp app;
	PluginContextFactory::instance ().setPluginContext (&app);
	if (measuring)
	{
		const int code = measureSounds (measurePlugin, measureUid);
		releaseModules ();
		OleUninitialize ();
		ExitProcess (static_cast<UINT> (code));
	}

	WNDCLASSW wc {};
	wc.lpfnWndProc = editorProc;
	wc.hInstance = GetModuleHandleW (nullptr);
	wc.hCursor = LoadCursor (nullptr, IDC_ARROW);
	wc.hbrBackground = reinterpret_cast<HBRUSH> (COLOR_WINDOW + 1);
	wc.lpszClassName = L"SuonatoreEditor";
	RegisterClassW (&wc);
	WNDCLASSW cc {};
	cc.lpfnWndProc = commandsProc;
	cc.hInstance = GetModuleHandleW (nullptr);
	cc.lpszClassName = L"SuonatoreCommands";
	RegisterClassW (&cc);
	HWND commands = CreateWindowExW (0, L"SuonatoreCommands", L"", 0, 0, 0, 0, 0, HWND_MESSAGE, nullptr, GetModuleHandleW (nullptr), nullptr);

	if (offline)
		Plug::processMode = kOffline;
	Host host (suonatorePath, offline);
	theHost = &host;
	if (!host.start ())
		return 1;

	// The commands: read on a thread of their own, handled on this one (the windows' thread). The end of stdin
	// (VS Code gone): the states kept, then out.
	const DWORD mainThread = GetCurrentThreadId ();
	std::thread reader ([mainThread, commands] {
		std::string line;
		while (std::getline (std::cin, line))
		{
			if (!line.empty () && line.back () == '\r')
				line.pop_back ();
			if (line.empty ())
				continue;
			if (theHost && theHost->handleNow (line))
				continue;
			{
				std::lock_guard<std::mutex> g (queueLock);
				queue.push_back (line);
			}
			PostMessageW (commands, WM_COMMANDS, 0, 0);
		}
		PostThreadMessageW (mainThread, WM_QUIT, 0, 0);
	});
	reader.detach ();

	MSG msg;
	while (GetMessageW (&msg, nullptr, 0, 0) > 0)
	{
		TranslateMessage (&msg);
		DispatchMessageW (&msg);
	}
	host.stop ();
	releaseModules ();
	say ("{\"event\":\"bye\"}");
	OleUninitialize ();
	// (a plugin's threads may still hold on: out without waiting for them)
	ExitProcess (0);
}
