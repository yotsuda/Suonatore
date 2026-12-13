// What a sound sounds at its keys (measure.h, pitch.h).

#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>

#include <chrono>
#include <cmath>
#include <cstdio>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <sstream>
#include <thread>
#include <vector>

#include "pluginterfaces/vst/ivstmidicontrollers.h"

#include "json.h"
#include "measure.h"
#include "pitch.h"
#include "plug.h"

using namespace Steinberg;
using namespace Steinberg::Vst;
using suonatore::json::quote;

namespace suonatore::host {
namespace {

constexpr double Rate = 48000;
constexpr int Block = 256;
// The keys struck: C2 to C6 — a bass's and a piccolo's alike sound at some of them (a key outside a sound's zones is silent,
// and left out); a sound an octave off is off at each.
constexpr int Keys[] = {36, 48, 60, 72, 84};
constexpr float Velocity = 0.8f;
// A sound just read is not ready (HALion Sonic reads its samples behind the scenes: up to seconds, and it cuts what it plays
// once it has them — engine.h Track::steady): its keys struck together until it answers, held on past the cut, then let go.
constexpr double AnswerGiveUpS = 8.0;
constexpr double StrikeAgainS = 0.25;
constexpr double HoldAfterAnswerS = 0.6;
constexpr float Silence = 1e-4f;
// A key: its attack passed over (a pluck's or a hammer's noise has no period), then this many samples measured — two
// periods of 20 Hz and more.
constexpr double AttackS = 0.15;
constexpr size_t Measured = 8192;
constexpr float Heard = 1e-3f;   // (quieter: the key is outside the sound's zones)
// Let go, it rings out — till quiet, or this long, then all its sounds off (a pad's long release must not sound under the
// next key).
constexpr double RingOutS = 0.6;

void out (const std::string& line)
{
	std::fwrite (line.data (), 1, line.size (), stdout);
	std::fputc ('\n', stdout);
	std::fflush (stdout);
}

void wait (std::chrono::steady_clock::time_point until);

/** The instrument played as a sound card would play it — block by block, no faster than the clock (a sampler streams its
 *  samples from the disk as they are played). */
class Player
{
public:
	explicit Player (Plug& p) : plug (p), start (std::chrono::steady_clock::now ()) {}

	void note (bool on, int key)
	{
		Event e {};
		e.type = on ? Event::kNoteOnEvent : Event::kNoteOffEvent;
		if (on) { e.noteOn.channel = 0; e.noteOn.pitch = static_cast<int16> (key); e.noteOn.velocity = Velocity; e.noteOn.noteId = -1; }
		else { e.noteOff.channel = 0; e.noteOff.pitch = static_cast<int16> (key); e.noteOff.noteId = -1; }
		plug.eventsIn ().addEvent (e);
	}

	/** One block; its loudest sample. `into`: its samples, the two channels' mean, added. */
	float block (std::vector<float>* into = nullptr)
	{
		BlockTime t;
		t.samples = played;
		plug.process (t, Rate, Block);
		played += Block;
		const float* l = plug.left ();
		const float* r = plug.right ();
		float peak = 0;
		for (int i = 0; l && i < Block; ++i)
		{
			const float s = 0.5f * (l[i] + (r ? r[i] : l[i]));
			peak = std::max (peak, std::max (std::abs (l[i]), r ? std::abs (r[i]) : 0.f));
			if (into)
				into->push_back (s);
		}
		wait (start + std::chrono::duration_cast<std::chrono::steady_clock::duration> (std::chrono::duration<double> (played / Rate)));
		return peak;
	}

	/** Blocks for `seconds`, or till a block's loudest sample is `quietAt` or quieter, or `loudAt` or louder (each when > 0);
	 *  the last block's. */
	float run (double seconds, float quietAt = 0, float loudAt = 0)
	{
		float peak = 0;
		for (double s = 0; s < seconds; s += Block / Rate)
		{
			peak = block ();
			if ((quietAt > 0 && peak <= quietAt) || (loudAt > 0 && peak >= loudAt))
				break;
		}
		return peak;
	}

private:
	Plug& plug;
	std::chrono::steady_clock::time_point start;
	double played = 0;
};

/** Till `until`, the thread's messages handled meanwhile: a plugin finishes its work on the thread that made it (HALion Sonic
 *  read a sound and sounded nothing for 10 s while this thread only slept). */
void wait (std::chrono::steady_clock::time_point until)
{
	for (;;)
	{
		MSG msg;
		while (PeekMessageW (&msg, nullptr, 0, 0, PM_REMOVE))
		{
			TranslateMessage (&msg);
			DispatchMessageW (&msg);
		}
		const auto left = std::chrono::duration_cast<std::chrono::milliseconds> (until - std::chrono::steady_clock::now ()).count ();
		if (left <= 0)
			return;
		MsgWaitForMultipleObjects (0, nullptr, FALSE, static_cast<DWORD> (left), QS_ALLINPUT);
	}
}

bool readFile (const std::filesystem::path& p, std::string& bytes)
{
	std::ifstream f (p, std::ios::binary);
	if (!f)
		return false;
	std::ostringstream s;
	s << f.rdbuf ();
	bytes = s.str ();
	return true;
}

std::string measureOne (Plug& plug, const std::string& file)
{
	std::string bytes;
	if (!readFile (std::filesystem::u8path (file), bytes))
		return "{\"file\":" + quote (file) + ",\"error\":\"not read\"}";
	if (!plug.loadPreset (bytes))
		return "{\"file\":" + quote (file) + ",\"error\":\"not one of the instrument's sounds\"}";
	const auto t0 = std::chrono::steady_clock::now ();
	Player p (plug);
	// (struck again and again: a key struck before the sound was read is never sounded — [GM 034] Electric Bass (Finger),
	// struck once, was silent the 8 s through)
	bool answered = false;
	for (double s = 0; s < AnswerGiveUpS && !answered; s += StrikeAgainS)
	{
		for (int k : Keys)
			p.note (true, k);
		answered = p.run (StrikeAgainS, 0, Silence) >= Silence;
		if (!answered)
			for (int k : Keys)
				p.note (false, k);
	}
	p.run (HoldAfterAnswerS);
	for (int k : Keys)
		p.note (false, k);
	p.run (RingOutS, Silence);
	plug.controller (0, kCtrlAllSoundsOff, 0, 0);
	p.run (0.05);
	std::string keys;
	for (int k : Keys)
	{
		p.note (true, k);
		std::vector<float> x;
		x.reserve (Measured + Block);
		const int skip = static_cast<int> (AttackS * Rate / Block);
		for (int i = 0; i < skip; ++i)
			p.block ();
		while (x.size () < Measured)
			p.block (&x);
		p.note (false, k);
		float peak = 0;
		for (float s : x)
			peak = std::max (peak, std::abs (s));
		const double hz = peak >= Heard ? fundamental (x.data (), x.size (), Rate) : 0;
		char b[96];
		if (hz > 0)
			std::snprintf (b, sizeof b, "%s[%d,%.2f,%.5f]", keys.empty () ? "" : ",", k, midiOf (hz), peak);
		else
			std::snprintf (b, sizeof b, "%s[%d,null,%.5f]", keys.empty () ? "" : ",", k, peak);
		keys += b;
		p.run (RingOutS, Silence);
		plug.controller (0, kCtrlAllSoundsOff, 0, 0);
		p.run (0.05);
	}
	const double ms = std::chrono::duration<double, std::milli> (std::chrono::steady_clock::now () - t0).count ();
	char tail[64];
	std::snprintf (tail, sizeof tail, "],\"answered\":%s,\"ms\":%.0f}", answered ? "true" : "false", ms);
	return "{\"file\":" + quote (file) + ",\"keys\":[" + keys + tail;
}

} // namespace

int measureSounds (const std::string& pluginPath, const std::string& uid)
{
	std::string why;
	auto plug = Plug::load (pluginPath, uid, Rate, Block, why);
	if (!plug)
	{
		out ("{\"error\":" + quote ("the instrument could not be loaded: " + why) + "}");
		return 1;
	}
	out ("{\"ready\":" + quote (plug->name ()) + "}");
	std::string line;
	while (std::getline (std::cin, line))
	{
		if (!line.empty () && line.back () == '\r')
			line.pop_back ();
		if (!line.empty ())
			out (measureOne (*plug, line));
	}
	plug.reset ();
	return 0;
}

} // namespace suonatore::host
