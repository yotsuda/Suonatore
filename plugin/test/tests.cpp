// The plugin's tests that need no DAW: the JSON reader, the snapshot of a part, the player block by block,
// the frames and the sessions' files. A plain program: it prints each failure and returns how many.
#include <cmath>
#include <cstdio>
#include <filesystem>
#include <fstream>
#include <string>
#include <vector>

#include <chrono>
#include <cstdlib>
#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <psapi.h>
#pragma comment(lib, "psapi.lib")
#endif

#include "audio.h"
#include "capture.h"
#include "json.h"
#include "link.h"
#include "pitch.h"
#include "player.h"
#include "sound.h"
#include "transport.h"

using namespace suonatore;

static int failures = 0, checks = 0;
#define CHECK(cond)                                                              \
	do {                                                                         \
		++checks;                                                                \
		if (!(cond)) {                                                           \
			++failures;                                                          \
			std::printf ("FAIL %s:%d  %s\n", __FILE__, __LINE__, #cond);         \
		}                                                                        \
	} while (0)

static Snapshot part (const std::string& notes, const std::string& pedals = "[]")
{
	const std::string text = "{\"type\":\"part\",\"version\":1,\"name\":\"lead\",\"channel\":2,\"program\":0,\"muted\":false,\"inScore\":true,\"notes\":" + notes + ",\"pedals\":" + pedals + "}";
	json::Value v;
	Snapshot s;
	CHECK (json::parse (text, v));
	CHECK (snapshotOf (v, text, s));
	return s;
}

static void testJson ()
{
	json::Value v;
	CHECK (json::parse (R"({"a":[1,-2.5e1,true,null],"s":"x\"\u00fc\ud83c\udfb5","o":{}})", v));
	CHECK (v["a"].at (1).num () == -25);
	CHECK (v["a"].at (2).boolean);
	CHECK (v["a"].at (3).isNull ());
	CHECK (v["s"].str () == "x\"\xC3\xBC\xF0\x9F\x8E\xB5");
	CHECK (v["o"].isObject () && v["missing"].isNull ());
	std::string error;
	CHECK (!json::parse ("{\"a\":1,}", v, &error) && !error.empty ());
	CHECK (!json::parse ("[1] 2", v));
	CHECK (json::quote ("a\"b\\c\n\x01") == "\"a\\\"b\\\\c\\n\\u0001\"");
	json::Value back;
	CHECK (json::parse (json::quote ("ドレミ\t\""), back) && back.str () == "ドレミ\t\"");
}

static void testSnapshot ()
{
	Snapshot s = part ("[[2,1,64,80,2,0],[0,1,60,90,2,0],[1,0.5,62,200,5,0]]", "[[0,true],[4,false]]");
	CHECK (s.notes.size () == 3);
	CHECK (s.notes[0].key == 60 && s.notes[1].key == 62 && s.notes[2].key == 64); // put in place order
	CHECK (s.notes[1].vel == 127 && s.notes[1].ch == 5);                            // clamped; its own channel
	CHECK (s.pedals.size () == 2 && s.pedals[0].down && !s.pedals[1].down && s.pedals[0].ch == 2);
	CHECK (s.channel == 2 && s.name == "lead");
	json::Value v;
	Snapshot t;
	CHECK (json::parse ("{\"type\":\"tempo\"}", v) && !snapshotOf (v, "", t));
}

static std::vector<MidiOut> run (Player& p, const Snapshot* s, bool playing, double q, double qps, int samples)
{
	std::vector<MidiOut> out;
	out.reserve (Player::MaxOut);
	p.block (s, playing, q, qps, samples, out);
	return out;
}

// An expression map played (docs/expression-design.md): the keyswitches struck before their notes, the dynamics' controller
// before the notes' attack, and at a start in the middle the keyswitch and the values standing there sent again.
static void testExpression ()
{
	// The second change of sound: a keyswitch (velocity 120), a controller and a program change, on channel 4 (3 from 0).
	const std::string text = "{\"type\":\"part\",\"version\":1,\"name\":\"vn\",\"channel\":3,\"program\":40,\"muted\":false,\"inScore\":true,"
	                         "\"notes\":[[0,1,72,80,3,0],[1,1,74,80,3,0],[2,1,76,80,3,0]],\"pedals\":[],"
	                         "\"switches\":[[0,[[147,25,100]]],[1.984375,[[147,26,120],[179,32,40],[195,5,0]]]],\"ccs\":[[0,11,49],[1,11,96]]}";
	json::Value v;
	Snapshot s;
	CHECK (json::parse (text, v) && snapshotOf (v, text, s));
	CHECK (s.switches.size () == 2 && s.switches[1].count == 3 && s.ccs.size () == 2 && s.ccs[1].value == 96 && s.ccs[0].ch == 3);
	CHECK (s.notes.size () == 3);

	const double qps = 120.0 / 60.0 / 48000.0;
	Player p;
	auto first = run (p, &s, true, 0, qps, 480);
	// At sample 0: the controller, then the keyswitch, then the note.
	CHECK (first.size () >= 3 && first[0].kind == MidiOut::Kind::Cc && first[0].key == 11 && first[0].vel == 49);
	CHECK (first[1].kind == MidiOut::Kind::On && first[1].key == 25 && first[1].ch == 3 && first[2].kind == MidiOut::Kind::On && first[2].key == 72);

	// A start at q 2.5 (the third note sounding, its change passed): the keyswitch 26, CC32 40, program 5 and CC11 96 again.
	Player q;
	auto mid = run (q, &s, true, 2.5, qps, 480);
	bool cc96 = false, ks26 = false, cc32 = false, pc5 = false;
	for (auto& e : mid)
	{
		cc96 |= e.kind == MidiOut::Kind::Cc && e.key == 11 && e.vel == 96 && e.offset == 0;
		ks26 |= e.kind == MidiOut::Kind::On && e.key == 26 && e.vel == 120 && e.offset == 0;
		cc32 |= e.kind == MidiOut::Kind::Cc && e.key == 32 && e.vel == 40 && e.offset == 0;
		pc5 |= e.kind == MidiOut::Kind::Program && e.key == 5 && e.ch == 3 && e.offset == 0;
	}
	CHECK (cc96 && ks26 && cc32 && pc5);
	// The keyswitch struck again is let go soon after.
	int offs = 0;
	for (int b = 1; b < 10; ++b)
		for (auto& e : run (q, &s, true, 2.5 + b * 480 * qps, qps, 480))
			offs += e.kind == MidiOut::Kind::Off && e.key == 26;
	CHECK (offs == 1);
	// Played on block by block, nothing is sent again.
	Player r;
	int ccs = 0;
	for (int b = 0; b < 300; ++b)
		for (auto& e : run (r, &s, true, b * 480 * qps, qps, 480))
			ccs += e.kind == MidiOut::Kind::Cc;
	CHECK (ccs == 3);   // the dynamics' two, the change of sound's one
}

static void testPlayer ()
{
	// 120 bpm at 48 kHz: a quarter is 24000 samples; blocks of 4800 samples are a fifth of a quarter.
	const double qps = 120.0 / 60.0 / 48000.0;
	const int block = 4800;
	Snapshot s = part ("[[0,1,60,90,2,0],[1,0.5,62,90,2,0],[1,1,67,90,2,0]]", "[[0.5,true]]");
	Player p;
	int ons = 0, offs = 0, pedals = 0;
	std::vector<std::pair<double, MidiOut>> all;
	for (int b = 0; b < 15; ++b)
	{
		const double q = b * block * qps;
		for (auto& e : run (p, &s, true, q, qps, block))
		{
			all.push_back ({q + e.offset * qps, e});
			ons += e.kind == MidiOut::Kind::On;
			offs += e.kind == MidiOut::Kind::Off;
			pedals += e.kind == MidiOut::Kind::Pedal;
		}
	}
	CHECK (ons == 3 && offs == 3 && pedals == 1);
	auto at = [&] (MidiOut::Kind k, int key) {
		for (auto& [q, e] : all)
			if (e.kind == k && e.key == key)
				return q;
		return -1.0;
	};
	CHECK (std::abs (at (MidiOut::Kind::On, 60) - 0) < 1e-6);
	CHECK (std::abs (at (MidiOut::Kind::Off, 60) - 1) < 1e-4);
	CHECK (std::abs (at (MidiOut::Kind::On, 62) - 1) < 1e-4);
	CHECK (std::abs (at (MidiOut::Kind::Off, 62) - 1.5) < 1e-4);
	CHECK (std::abs (at (MidiOut::Kind::Off, 67) - 2) < 1e-4);
	CHECK (std::abs (at (MidiOut::Kind::Pedal, 64) - 0.5) < 1e-4);
	// At q 1 the off of 60 comes before the ons.
	size_t off60 = 0, on62 = 0;
	for (size_t i = 0; i < all.size (); ++i)
	{
		if (all[i].second.kind == MidiOut::Kind::Off && all[i].second.key == 60) off60 = i;
		if (all[i].second.kind == MidiOut::Kind::On && all[i].second.key == 62) on62 = i;
	}
	CHECK (off60 < on62);
	CHECK (p.sounding () == 0);

	// Stopped while a note sounds: it goes off, and the pedal goes up.
	Player p2;
	run (p2, &s, true, 0, qps, block);
	run (p2, &s, true, block * qps, qps, block);
	run (p2, &s, true, block * qps * 2, qps, block); // q 0.4–0.6: the pedal comes down at 0.5
	auto stop = run (p2, &s, false, 0, qps, block);
	bool off = false, up = false;
	for (auto& e : stop)
	{
		off = off || (e.kind == MidiOut::Kind::Off && e.key == 60);
		up = up || (e.kind == MidiOut::Kind::Pedal && e.vel == 0);
	}
	CHECK (off && up && p2.sounding () == 0);
	CHECK (run (p2, &s, false, 0, qps, block).empty ());

	// A jump (a loop back to 0): what sounded is let go, and the note at 0 sounds again.
	Player p3;
	run (p3, &s, true, 0, qps, block);
	auto jump = run (p3, &s, true, 0, qps, block);
	CHECK (jump.size () >= 2 && jump[0].kind == MidiOut::Kind::Off && jump[0].key == 60);
	bool again = false;
	for (auto& e : jump) again = again || (e.kind == MidiOut::Kind::On && e.key == 60);
	CHECK (again);

	// A new snapshot while 60 sounds: it ends where it was to end (q 1), though the new 60 is shorter;
	// the next note comes from the new snapshot.
	Snapshot t = part ("[[0,0.25,60,90,2,0],[1,1,72,90,2,0]]");
	Player p4;
	run (p4, &s, true, 0, qps, block);
	std::vector<std::pair<double, MidiOut>> rest;
	for (int b = 1; b < 10; ++b)
		for (auto& e : run (p4, &t, true, b * block * qps, qps, block))
			rest.push_back ({b * block * qps + e.offset * qps, e});
	CHECK (!rest.empty () && rest[0].second.kind == MidiOut::Kind::Off && rest[0].second.key == 60 && std::abs (rest[0].first - 1) < 1e-4);
	bool on72 = false, on62b = false;
	for (auto& [q, e] : rest)
	{
		on72 = on72 || (e.kind == MidiOut::Kind::On && e.key == 72);
		on62b = on62b || (e.kind == MidiOut::Kind::On && e.key == 62);
	}
	CHECK (on72 && !on62b);

	// A note within one block: on and off in it, in order.
	Snapshot u = part ("[[0.05,0.05,70,90,0,0]]");
	Player p5;
	auto short1 = run (p5, &u, true, 0, qps, block);
	CHECK (short1.size () == 2 && short1[0].kind == MidiOut::Kind::On && short1[1].kind == MidiOut::Kind::Off && short1[0].offset < short1[1].offset);

	// A repeated key while it still sounds: off, then on, at the same sample.
	Snapshot r = part ("[[0,2,60,90,0,0],[1,1,60,90,0,0]]");
	Player p6;
	std::vector<MidiOut> seq;
	for (int b = 0; b < 15; ++b)
		for (auto& e : run (p6, &r, true, b * block * qps, qps, block))
			seq.push_back (e);
	int on = 0, of = 0;
	for (auto& e : seq) { on += e.kind == MidiOut::Kind::On; of += e.kind == MidiOut::Kind::Off; }
	CHECK (on == 2 && of == 2);

	// A tempo change inside a block (162 to 80 bpm at q 16): the next block starts short of the end the old tempo
	// foresaw — not a jump: the note just begun at 16 sounds on. A seek is still one.
	{
		Snapshot b = part ("[[16,2,53,90,0,0]]");
		Player tp;
		const double fast = 162.0 / 60.0 / 48000.0, slow = 80.0 / 60.0 / 48000.0;
		const int big = 8192;                                     // a big block, as a DAW computing ahead gives
		const double q0 = 16 - fast * big / 2;                    // the change halfway through it
		auto first = run (tp, &b, true, q0, fast, big);
		CHECK (first.size () == 1 && first[0].kind == MidiOut::Kind::On);
		const double next = 16 + slow * big / 2;                  // where the DAW really is after it
		auto second = run (tp, &b, true, next, slow, big);
		CHECK (second.empty () && tp.sounding () == 1 && tp.jumps.load () == 0);
		auto seek = run (tp, &b, true, 4, slow, big);
		CHECK (!seek.empty () && seek[0].kind == MidiOut::Kind::Off && tp.jumps.load () == 1);
	}

	// A host block across the cycle's end (Cubase hands it whole): split there, the rest played from the cycle's
	// start — the note on its first beat sounds (owner's report 2026-11-29: it went unplayed, the next block
	// starting past the start).
	{
		const Snapshot c = part ("[[0,1,60,90,2],[3.5,0.5,64,90,2]]");
		CHECK (cycleSplit (3.9, qps, block, true, 0, 4) == 2400);
		CHECK (cycleSplit (3.0, qps, block, true, 0, 4) == block);
		CHECK (cycleSplit (3.9, qps, block, false, 0, 4) == block);
		Player cp;
		run (cp, &c, true, 3.7, qps, block);
		std::vector<MidiOut> out;
		out.reserve (Player::MaxOut);
		cp.block (&c, true, 3.9, qps, 2400, out);
		cp.block (&c, true, 0, qps, block - 2400, out, 2400);
		bool on = false;
		for (auto& e : out)
			if (e.kind == MidiOut::Kind::On && e.key == 60)
				on = e.offset == 2400;
		CHECK (on);
		CHECK (cp.jumps.load () == 1);
		run (cp, &c, true, 0.1, qps, block);   // (the host's next block, just past the split part's end)
		CHECK (cp.jumps.load () == 1);
	}

	// …and with the cycle's range not told, the jump past the start still plays the note on it, at the block's start
	// (owner's report 2026-11-29: the cycle 8 to 16 turned from 16.027 to 8.027, melody2's first note unplayed).
	{
		const Snapshot c = part ("[[8,1,62,90,2],[15,1,64,90,2]]");
		Player jp;
		run (jp, &c, true, 16.0 - 0.2 + 0.027, qps, block);   // (ends at 16.027)
		auto turned = run (jp, &c, true, 8.027, qps, block);
		bool on = false;
		for (auto& e : turned)
			if (e.kind == MidiOut::Kind::On && e.key == 62)
				on = e.offset == 0;
		CHECK (on && jp.jumps.load () == 1);
		// Played on without a jump: no note before the block's start is played again.
		auto next = run (jp, &c, true, 8.227, qps, block);
		bool again = false;
		for (auto& e : next)
			if (e.kind == MidiOut::Kind::On && e.key == 62)
				again = true;
		CHECK (!again);
	}

	// A small step ahead just after a cycle's turn is no seek: the cycle's first note sounds on, and a note begun in the
	// step is played at the block's start (owner's report 2026-11-29: 0.027 to 0.093, melody2's first note cut).
	{
		const Snapshot c = part ("[[0,1,62,90,2],[0.05,0.5,67,90,2]]");
		Player sp;
		run (sp, &c, true, 31.8, qps, block);
		std::vector<MidiOut> out;
		out.reserve (Player::MaxOut);
		sp.block (&c, true, 31.8 + 0.2 - 0.027, qps, block, out);   // (the turn: 31.973 to 32.173, its end not split)
		run (sp, &c, true, 0.0, qps, 648);                           // (the cycle's start to 0.027)
		auto stepped = run (sp, &c, true, 0.093, qps, block);
		bool cut = false, late = false;
		for (auto& e : stepped)
		{
			if (e.kind == MidiOut::Kind::Off && e.key == 62)
				cut = true;
			if (e.kind == MidiOut::Kind::On && e.key == 67 && e.offset == 0)
				late = true;
		}
		CHECK (!cut && late);
		CHECK (sp.sounding () == 2);
	}

	// A block of no samples while it plays is no stop: what sounds goes on, and the next block plays on from there.
	{
		const Snapshot c = part ("[[0,2,48,90,2]]");
		Player zp;
		run (zp, &c, true, 0, qps, block);
		CHECK (zp.sounding () == 1);
		CHECK (run (zp, &c, true, 0.2, qps, 0).empty () && zp.sounding () == 1);
		auto next = run (zp, &c, true, 0.2, qps, block);
		CHECK (next.empty () && zp.sounding () == 1 && zp.jumps.load () == 0);
	}

	// How far ahead of what is heard the DAW computes: REAPER fills 0.2 s ahead at once as it starts, then keeps there;
	// a jump keeps it; a stop starts it again from 0 (owner's report 2026-11-29: the first notes never lit).
	{
		Ahead a;
		CHECK (a.block (true, 1000, 0.01) == 0);
		double lead = 0;
		for (int i = 1; i < 20; ++i)
			lead = a.block (true, 1000 + i * 0.25, 0.01);   // (the 0.2 s ahead, computed in 5 ms)
		CHECK (lead > 180 && lead < 190);
		for (int i = 0; i < 100; ++i)
			lead = a.block (true, 1005 + i * 10, 0.01);     // (then at the pace of the sound)
		CHECK (lead > 190 && lead < 200);
		CHECK (a.block (false, 3000, 0.01) == 0);
		CHECK (a.block (true, 4000, 0.01) == 0);
	}

	// …counted anew at a seek (REAPER fills ahead again) and after a pause of the blocks; kept at a cycle's turn
	// (owner's report 2026-11-30: Play pressed again and again while it played, the lead grew past a second).
	{
		Ahead a;
		const double bq = 0.04;   // (a block: 10 ms at 240 bpm)
		double t = 0, q = 0, lead = 0;
		for (int i = 0; i < 40; ++i, q += bq)
			lead = a.block (true, t += (i < 20 ? 0.25 : 10), 0.01, q, q + bq, 0, 16);
		CHECK (lead > 150);
		lead = a.block (true, t += 10, 0.01, 0, bq, 0, 16);            // (a seek back to 0, not a cycle's turn: q was 1.6)
		CHECK (lead == 0);
		q = bq;
		for (int i = 0; i < 20; ++i, q += bq)
			lead = a.block (true, t += 0.25, 0.01, q, q + bq, 0, 16);
		const double filled = a.block (true, t += 10, 0.01, q, q + bq, 0, 16);
		q += bq;
		CHECK (filled > 150);
		CHECK (a.block (true, t += 400, 0.01, q, q + bq, 0, 16) == 0);  // (a pause of the blocks: counted anew)
		Ahead c;
		q = 15.8;
		for (int i = 0; i < 20; ++i, q += bq)
			lead = c.block (true, t += 0.25, 0.01, q, q + bq, 8, 16.6);
		const double before = c.block (true, t += 10, 0.01, q, q + bq, 8, 16.6);
		CHECK (c.block (true, t += 10, 0.01, 8.0, 8.0 + bq, 8, 16.6) > before - 20);   // (the cycle turned: kept)
	}

	// No snapshot yet: nothing, and nothing breaks.
	Player p7;
	CHECK (run (p7, nullptr, true, 0, qps, block).empty ());
}

static void testSlot ()
{
	SnapshotSlot slot;
	CHECK (slot.load () == nullptr);
	auto a = std::make_unique<Snapshot> ();
	a->version = 1;
	slot.publish (std::move (a));
	CHECK (slot.load () && slot.load ()->version == 1);
	auto b = std::make_unique<Snapshot> ();
	b->version = 2;
	slot.publish (std::move (b));
	CHECK (slot.load ()->version == 2);
}

static void testFrames ()
{
	std::string bytes = frame ("{\"type\":\"a\"}") + frame ("{\"type\":\"b\",\"s\":\"\xE3\x83\x89\"}");
	for (size_t step : {size_t (1), size_t (3), bytes.size ()})
	{
		FrameReader r;
		std::vector<std::string> got;
		for (size_t i = 0; i < bytes.size (); i += step)
			CHECK (r.push (bytes.data () + i, std::min (step, bytes.size () - i), got));
		CHECK (got.size () == 2 && got[0] == "{\"type\":\"a\"}" && got[1].find ("\xE3\x83\x89") != std::string::npos);
	}
	FrameReader big;
	std::vector<std::string> none;
	const char huge[4] = {0, 0, 0, 0x7F};
	CHECK (!big.push (huge, 4, none));
}

static void testSessions ()
{
	namespace fs = std::filesystem;
	const fs::path dir = fs::temp_directory_path () / "suonatore-tests-sessions";
	fs::remove_all (dir);
	fs::create_directories (dir);
	std::ofstream (dir / "1.json") << R"({"protocol":1,"port":1001,"token":"aa","pid":1,"documents":["C:\\songs\\other.lys"]})";
	std::ofstream (dir / "2.json") << R"({"protocol":1,"port":1002,"token":"bb","pid":2,"documents":["C:\\songs\\Book.lys"]})";
	std::ofstream (dir / "3.json") << R"({"protocol":2,"port":1003,"token":"cc","pid":3,"documents":[]})";
	std::ofstream (dir / "4.json") << "not json";
	auto s = findSessions (dir.string (), "c:/songs/book.lys");
	CHECK (s.size () == 2);
	CHECK (!s.empty () && s[0].port == 1002 && s[0].token == "bb");
	fs::remove_all (dir);
#ifdef _WIN32
	CHECK (pathKey ("C:\\Songs\\Book.lys\\") == pathKey ("c:/songs/book.lys"));
#endif
	CHECK (!sessionsFolder ().empty ());
}

// The sound (sound.h): the font Lily#'s Sound Font extension carries, read once and shared; a note on a flute
// (program 73) sounds at its pitch, the kit sounds on channel 10, and a kind it does not read is said so.
// The font is the repository's next door (skipped when it is not there).
static void testSound ()
{
	// (the Lily# repository beside this one: this file is plugin/test/, three folders down from their common folder)
	const char* path = std::getenv ("SUONATORE_TEST_FONT");
	std::string font = path ? path
	                        : (std::filesystem::path (__FILE__).parent_path () / "../../../LilySharp/editors/vscode-soundfont/soundfont/MuseScore_General.sf3")
	                              .lexically_normal ().string ();
	if (!std::filesystem::exists (font))
	{
		std::printf ("(no sound font at %s: the sound is not tested)\n", font.c_str ());
		return;
	}
	std::string why;
	const auto t0 = std::chrono::steady_clock::now ();
	auto f = loadFont (font, why);
	const auto ms = std::chrono::duration_cast<std::chrono::milliseconds> (std::chrono::steady_clock::now () - t0).count ();
	std::printf ("(the font read in %lld ms)\n", static_cast<long long> (ms));
#ifdef _WIN32
	{
		PROCESS_MEMORY_COUNTERS_EX pmc {};
		if (GetProcessMemoryInfo (GetCurrentProcess (), reinterpret_cast<PROCESS_MEMORY_COUNTERS*> (&pmc), sizeof pmc))
			std::printf ("(memory once it is read: %llu MB in use, %llu MB at the most)\n",
			             static_cast<unsigned long long> (pmc.PrivateUsage >> 20), static_cast<unsigned long long> (pmc.PeakWorkingSetSize >> 20));
	}
#endif
	CHECK (f != nullptr);
	if (!f)
		return;
	CHECK (loadFont (font, why).get () == f.get ()); // read once, shared
	const int rate = 48000, n = 4800;
	Synth s (f, font);
	s.prepare (rate, 1024);
	s.program (73);
	std::vector<float> l (n), r (n);
	s.noteOn (0, 69, 100); // A4, 440 Hz
	s.render (l.data (), r.data (), n);
	double energy = 0;
	int crossings = 0;
	for (int i = 2400; i < n; ++i)
	{
		energy += l[i] * l[i];
		if ((l[i - 1] < 0) != (l[i] < 0))
			++crossings;
	}
	CHECK (energy > 1e-4);
	// The level (TrackGainDb): a flute's A4 at velocity 100 well below full scale, so tracks added up do not clip.
	float peak = 0;
	for (int i = 0; i < n; ++i)
		peak = std::max (peak, std::abs (l[i]));
	std::printf ("(A4 on a flute at velocity 100: peak %.1f dBFS)\n", 20 * std::log10 (peak));
	CHECK (peak > 0.02f && peak < 0.25f); // between -34 and -12 dBFS
	// 440 Hz over 0.05 s: about 44 rising and falling crossings.
	std::printf ("(A4 on a flute: %d zero crossings in 0.05 s)\n", crossings);
	CHECK (crossings > 30 && crossings < 70);
	s.noteOff (0, 69);
	s.silence ();
	// A piano's note let go: its release runs on past a second (the log's "stopped, yet the synth sounds" after Cubase's Stop,
	// 2026-11-30) — but quietly, and it ends: a tail, not a note held.
	{
		Synth p (f, font);
		p.prepare (rate, 1024);
		p.program (0);
		std::vector<float> pl (rate / 10), pr (rate / 10);
		p.noteOn (0, 72, 100);
		for (int k = 0; k < 5; ++k)
			p.render (pl.data (), pr.data (), rate / 10);
		p.noteOff (0, 72);
		float atOne = 0;
		double endsAt = -1;
		for (int k = 1; k <= 100 && endsAt < 0; ++k)
		{
			p.render (pl.data (), pr.data (), rate / 10);
			float pk = 0;
			for (float v : pl)
				pk = std::max (pk, std::abs (v));
			if (k == 11)
				atOne = pk;
			if (p.voices () == 0)
				endsAt = k / 10.0;
		}
		std::printf ("(a piano's C5 let go: %.1f dBFS a second after, its voices gone after %.1f s)\n", 20 * std::log10 (atOne + 1e-9f), endsAt);
		CHECK (endsAt > 0);
		// …and let go by note_off_all (the player's AllOff, at a stop), across the melody's keys.
		for (int key : {55, 62, 67, 74, 79})
		{
			Synth q (f, font);
			q.prepare (rate, 1024);
			q.program (0);
			q.noteOn (0, key, 100);
			for (int k = 0; k < 20; ++k)
				q.render (pl.data (), pr.data (), rate / 10);
			q.noteOff (0, key);
			q.silence ();
			double gone = -1;
			float peakAfterOne = 0;
			for (int k = 1; k <= 100 && gone < 0; ++k)
			{
				q.render (pl.data (), pr.data (), rate / 10);
				if (k > 10)
					for (float v : pl)
						peakAfterOne = std::max (peakAfterOne, std::abs (v));
				if (q.voices () == 0)
					gone = k / 10.0;
			}
			std::printf ("(piano key %d held 2 s, let go: voices gone after %.1f s, at most %.1f dBFS after the first second)\n", key, gone, 20 * std::log10 (peakAfterOne + 1e-9f));
		}
	}
	s.noteOn (9, 38, 100); // a snare on the kit
	s.render (l.data (), r.data (), 2400);
	double kit = 0;
	for (int i = 0; i < 2400; ++i)
		kit += l[i] * l[i];
	CHECK (kit > 1e-4);
	CHECK (loadFont ("C:/Windows/System32/drivers/gm.dls", why) == nullptr && why.find (".dls") != std::string::npos);
	CHECK (loadFont ("C:/nowhere/none.sf2", why) == nullptr && why.find ("no sound font") != std::string::npos);
}

// A voice's track (audio.h): a WAV read (16-bit mono, 32-bit float stereo), the score's seconds at a quarter by
// the tempo map, and the clip placed by them — from its `at`, before which and after which it is silent.
static void writeWav (const std::string& path, int format, int bits, int channels, int rate, const std::vector<float>& frames)
{
	std::ofstream f (path, std::ios::binary);
	const int bytes = bits / 8;
	const uint32_t data = static_cast<uint32_t> (frames.size () / channels * channels * bytes);
	auto u32 = [&] (uint32_t v) { f.write (reinterpret_cast<const char*> (&v), 4); };
	auto u16 = [&] (uint16_t v) { f.write (reinterpret_cast<const char*> (&v), 2); };
	f.write ("RIFF", 4); u32 (36 + data); f.write ("WAVEfmt ", 8); u32 (16);
	u16 (static_cast<uint16_t> (format)); u16 (static_cast<uint16_t> (channels)); u32 (rate); u32 (rate * channels * bytes);
	u16 (static_cast<uint16_t> (channels * bytes)); u16 (static_cast<uint16_t> (bits));
	f.write ("data", 4); u32 (data);
	for (float x : frames)
	{
		if (format == 3) f.write (reinterpret_cast<const char*> (&x), 4);
		else { int16_t s = static_cast<int16_t> (x * 32767); f.write (reinterpret_cast<const char*> (&s), 2); }
	}
}

static void testVoice ()
{
	namespace fs = std::filesystem;
	const auto dir = fs::temp_directory_path () / "suonatore-tests-voice";
	fs::create_directories (dir);
	Clip mono, stereo;
	std::string why;
	writeWav ((dir / "mono.wav").string (), 1, 16, 1, 24000, {0.5f, -0.5f, 0.25f});
	CHECK (readWav ((dir / "mono.wav").string (), mono, why));
	CHECK (mono.rate == 24000 && mono.left.size () == 3 && std::abs (mono.left[1] + 0.5f) < 1e-3 && mono.right[0] == mono.left[0]);
	writeWav ((dir / "stereo.wav").string (), 3, 32, 2, 48000, {0.1f, 0.2f, 0.3f, 0.4f});
	CHECK (readWav ((dir / "stereo.wav").string (), stereo, why));
	CHECK (stereo.left.size () == 2 && stereo.left[1] == 0.3f && stereo.right[1] == 0.4f);
	CHECK (!readWav ((dir / "none.wav").string (), stereo, why) && why.find ("no voice") != std::string::npos);
	fs::remove_all (dir);

	// 120 bpm for 4 quarters (2 s), then 60: q 6 is 2 + 2 = 4 s.
	TempoMap map;
	json::Value t;
	CHECK (json::parse (R"({"type":"tempo","tempo":[[0,120],[4,60]]})", t) && tempoOf (t, map));
	CHECK (std::abs (map.secondsAt (2) - 1) < 1e-9 && std::abs (map.secondsAt (6) - 4) < 1e-9);

	// A clip of a ramp (sample k is k), starting at the score's 1 s, at the output's own rate.
	Clip ramp;
	ramp.rate = 1000;
	ramp.at = 1;
	for (int k = 0; k < 1000; ++k) { ramp.left.push_back (static_cast<float> (k)); ramp.right.push_back (static_cast<float> (-k)); }
	std::vector<float> l (10, 0.f), r (10, 0.f);
	float g = 1.f;
	playClip (ramp, 1.5, 1000, l.data (), r.data (), 10, g, 1.f, 0.1f);   // from its sample 500
	CHECK (l[0] == 500 && l[9] == 509 && r[0] == -500);
	std::fill (l.begin (), l.end (), 0.f);
	playClip (ramp, 0.995, 1000, l.data (), r.data (), 10, g, 1.f, 0.1f); // 5 samples before it starts
	CHECK (l[0] == 0 && l[4] == 0 && l[5] == 0 && l[6] == 1);
	std::fill (l.begin (), l.end (), 0.f);
	playClip (ramp, 0.5, 2000, l.data (), r.data (), 10, g, 1.f, 0.1f);   // before it, at another rate: nothing
	CHECK (l[9] == 0);
	std::fill (l.begin (), l.end (), 0.f);
	playClip (ramp, 1.25, 2000, l.data (), r.data (), 4, g, 1.f, 0.1f);   // the output at twice its rate: half steps
	CHECK (l[0] == 250 && std::abs (l[1] - 250.5f) < 1e-4);

	// The DAW's tempo leaves the score's: the voice fades out over the gain's steps, and stays silent; back, it fades in.
	std::vector<float> f (12, 0.f), fr (12, 0.f);
	g = 1.f;
	playClip (ramp, 1.5, 1000, f.data (), fr.data (), 12, g, 0.f, 0.25f);
	CHECK (std::abs (f[0] - 500 * 0.75f) < 1e-3 && std::abs (f[2] - 502 * 0.25f) < 1e-3 && f[3] == 0 && f[11] == 0 && g == 0.f);
	std::fill (f.begin (), f.end (), 0.f);
	playClip (ramp, 1.5, 1000, f.data (), fr.data (), 12, g, 1.f, 0.25f);
	CHECK (std::abs (f[0] - 500 * 0.25f) < 1e-3 && f[3] == 503 && g == 1.f);

	// Whether the DAW plays the score's tempo: within 0.05 bpm, a change within 0.05 quarter counting.
	CHECK (map.agrees (1, 120) && map.agrees (1, 120.04) && !map.agrees (1, 100));
	CHECK (map.agrees (3.97, 60) && map.agrees (4.03, 120) && map.agrees (5, 60) && !map.agrees (5, 120));
}

// Suonatore Capture (capture.h): the DAW's sound from a quarter to a quarter, played straight through, or a failure.
static void testCapture ()
{
	// 1 quarter = 10 samples (qps 0.1); blocks of 8. The WAV's first sample is quarter 1 exactly.
	std::vector<float> l (8), r (8);
	auto fill = [&] (int base) { for (int i = 0; i < 8; ++i) { l[i] = static_cast<float> (base + i); r[i] = -l[i]; } };
	Recorder rec (1024);
	rec.arm (1, 3);
	fill (0);
	rec.block (false, 0, 0.1, l.data (), r.data (), 8);         // stopped: waits
	CHECK (rec.state () == Recorder::State::Waiting);
	rec.block (true, 0, 0.1, l.data (), r.data (), 8);          // q 0 to 0.8: before it yet
	CHECK (rec.state () == Recorder::State::Waiting);
	fill (8);
	rec.block (true, 0.8, 0.1, l.data (), r.data (), 8);        // crosses q 1 at its third sample
	CHECK (rec.state () == Recorder::State::Recording);
	for (int k = 16; k < 40; k += 8)
	{
		fill (k);
		rec.block (true, k * 0.1, 0.1, l.data (), r.data (), 8);
	}
	CHECK (rec.state () == Recorder::State::Done && std::abs (rec.at () - 3) < 1e-9);
	std::vector<float> got;
	CHECK (rec.drain (got) == 20);                               // q 1 to 3: 20 samples
	CHECK (got.size () == 40 && got[0] == 10 && got[1] == -10 && got[38] == 29);

	// A stop before the end, a jump (the ruler clicked, the score clicked), a start past the start: failed, and where.
	Recorder stop (1024);
	stop.arm (0, 4);
	stop.block (true, 0, 0.1, l.data (), r.data (), 8);
	stop.block (false, 0.8, 0.1, l.data (), r.data (), 8);
	CHECK (stop.state () == Recorder::State::Failed && stop.why () == Recorder::Why::Stopped && std::abs (stop.at () - 0.8) < 1e-9);
	Recorder jump (1024);
	jump.arm (0, 4);
	jump.block (true, 0, 0.1, l.data (), r.data (), 8);
	jump.block (true, 0.8 + Recorder::Slack / 2, 0.1, l.data (), r.data (), 8);   // (a host's rounding: the same playing)
	CHECK (jump.state () == Recorder::State::Recording);
	jump.block (true, 0.2, 0.1, l.data (), r.data (), 8);
	CHECK (jump.state () == Recorder::State::Failed && jump.why () == Recorder::Why::Jumped);
	Recorder late (1024);
	late.arm (0, 4);
	late.block (true, 2, 0.1, l.data (), r.data (), 8);
	CHECK (late.state () == Recorder::State::Failed && late.why () == Recorder::Why::NotFromStart);
	Recorder off (1024);
	off.arm (0, 4);
	off.block (true, 0, 0.1, l.data (), r.data (), 8);
	off.cancel ();
	CHECK (off.state () == Recorder::State::Failed && off.why () == Recorder::Why::Cancelled);
	off.reset ();
	CHECK (off.state () == Recorder::State::Idle);
	// The ring full (the writer not draining): failed, not torn.
	Recorder full (12);
	full.arm (0, 4);
	full.block (true, 0, 0.1, l.data (), r.data (), 8);
	full.block (true, 0.8, 0.1, l.data (), r.data (), 8);
	CHECK (full.state () == Recorder::State::Failed && full.why () == Recorder::Why::Overrun);

	// The WAV: float, stereo, the sizes in; read back as written. A discarded one is gone.
	namespace fs = std::filesystem;
	const fs::path dir = fs::temp_directory_path () / "suonatore-capture-test";
	fs::create_directories (dir);
	const std::string file = (dir / "take.wav").string ();
	WavWriter w;
	CHECK (w.open (file, 1000));
	w.write (got, 20);
	CHECK (w.close ());
	Clip back;
	std::string why;
	CHECK (readWav (file, back, why) && back.rate == 1000 && back.left.size () == 20 && back.left[0] == 10 && back.right[19] == -29);
	WavWriter gone;
	CHECK (gone.open ((dir / "gone.wav").string (), 1000));
	gone.discard ();
	CHECK (!fs::exists (dir / "gone.wav"));

	// The request, the claim (once), the status.
	const std::string folder = (dir / "capture").string ();
	fs::remove_all (folder);
	fs::create_directories (folder);
	{
		std::ofstream req (fs::u8path (folder) / "request.json");
		req << R"({"id":"t1","from":0,"to":32.5,"file":"C:\\x\\book.wav"})";
	}
	CaptureRequest q;
	CHECK (readCaptureRequest (folder, q) && q.id == "t1" && q.to == 32.5 && q.file == "C:\\x\\book.wav" && !q.cancel);
	CHECK (claimCapture (folder, "t1") && !claimCapture (folder, "t1"));
	writeCaptureStatus (folder, "t1", "{\"state\":\"done\"}");
	std::ifstream st (fs::u8path (folder) / "t1.json");
	std::string text ((std::istreambuf_iterator<char> (st)), std::istreambuf_iterator<char> ());
	CHECK (text == "{\"state\":\"done\"}");
	st.close ();
	fs::remove_all (dir);
}

// The host's transport (host/transport.h): the place moved on by the tempo map, A-B once and round, the pause, the end.
static void testTransport ()
{
	using namespace suonatore::host;
	Transport t;
	t.setMap ({{0, 120}, {4, 60}}, {{0, 3, 4}}, 8);
	CHECK (!t.next (480, 48000).playing);
	t.play (0, -1, false);
	BlockTime b = t.next (24000, 48000);   // half a second at 120: a quarter
	CHECK (b.playing && b.q == 0 && b.bpm == 120 && b.num == 3 && b.den == 4);
	b = t.next (24000, 48000);
	CHECK (std::abs (b.q - 1) < 1e-9 && b.samples == 24000);
	t.play (4, -1, false);
	b = t.next (48000, 48000);   // a second at 60: a quarter
	CHECK (b.bpm == 60 && std::abs (b.bar - 3) < 1e-9);
	CHECK (std::abs (t.next (1, 48000).q - 5) < 1e-6);
	// A-B once: the block that reaches B is played; the next is stopped.
	t.play (0, 1, false);
	CHECK (t.next (24000, 48000).playing);
	CHECK (!t.next (240, 48000).playing);
	// Round: past B, on from A by what went past.
	t.play (1, 2, true);
	b = t.next (36000, 48000);   // 1.5 quarters
	CHECK (b.cycle && b.cycleStart == 1 && b.cycleEnd == 2);
	b = t.next (1, 48000);
	CHECK (b.playing && std::abs (b.q - 1.5) < 1e-6);
	// The loop button: stopping at B instead, the place kept.
	t.loop (1, 2, false);
	b = t.next (12000, 48000);
	CHECK (!b.cycle && std::abs (b.q - 1.5) < 1e-3);
	// Paused, the place kept; on again from there.
	t.play (0, -1, false);
	t.next (24000, 48000);
	t.pause ();
	b = t.next (24000, 48000);
	CHECK (!b.playing && std::abs (b.q - 1) < 1e-9);
	t.pause ();
	CHECK (t.next (1, 48000).playing && std::abs (t.next (1, 48000).q - 1) < 1e-3);
	// The end: on past it by Tail, then stopped by itself.
	t.play (7, -1, false);
	for (int i = 0; i < 20 && t.isPlaying (); ++i)
		t.next (48000, 48000);
	CHECK (!t.isPlaying ());
}

// What a sound sounds at (pitch.h): its fundamental, not its loudest partial; nothing for a noise.
static void testPitch ()
{
	using suonatore::host::fundamental;
	using suonatore::host::midiOf;
	const double rate = 48000, pi = 3.14159265358979;
	auto tone = [&] (double hz, std::vector<std::pair<int, double>> partials) {
		std::vector<float> x (8192);
		for (size_t i = 0; i < x.size (); ++i)
			for (auto [h, a] : partials)
				x[i] += static_cast<float> (a * std::sin (2 * pi * hz * h * static_cast<double> (i) / rate));
		return x;
	};
	auto within = [] (double a, double b) { return std::abs (a - b) < 0.1; };
	// A sine at a bass's B♭0 (MIDI 22: Fingered Music Man's B♭1 an octave low), and at A4.
	auto low = tone (29.135, {{1, 0.5}});
	CHECK (within (midiOf (fundamental (low.data (), low.size (), rate)), 22));
	auto a4 = tone (440, {{1, 0.5}});
	CHECK (within (midiOf (fundamental (a4.data (), a4.size (), rate)), 69));
	// A bass's tone: its fundamental weak, its second partial loudest — still the fundamental (E1, MIDI 28).
	auto bass = tone (41.203, {{1, 0.05}, {2, 0.6}, {3, 0.3}, {4, 0.2}, {5, 0.1}});
	CHECK (within (midiOf (fundamental (bass.data (), bass.size (), rate)), 28));
	// No fundamental at all: the period of the partials 2, 3 and 4 (C3, MIDI 48).
	auto missing = tone (130.81, {{2, 0.4}, {3, 0.3}, {4, 0.2}});
	CHECK (within (midiOf (fundamental (missing.data (), missing.size (), rate)), 48));
	// A noise: no pitch.
	std::vector<float> noise (8192);
	uint32_t seed = 12345;
	for (auto& s : noise)
	{
		seed = seed * 1664525u + 1013904223u;
		s = static_cast<float> (seed >> 8) / static_cast<float> (1u << 24) - 0.5f;
	}
	CHECK (fundamental (noise.data (), noise.size (), rate) == 0);
}

int main ()
{
	testPitch ();
	testTransport ();
	testCapture ();
	testVoice ();
	testSound ();
	testJson ();
	testSnapshot ();
	testPlayer ();
	testExpression ();
	testSlot ();
	testFrames ();
	testSessions ();
	std::printf ("%d checks, %d failed\n", checks, failures);
	return failures;
}
