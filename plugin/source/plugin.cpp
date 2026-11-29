#include "plugin.h"

#include <chrono>
#include <cstdlib>
#include <ctime>
#include <filesystem>
#include <fstream>
#include <mutex>
#include <string>

#include "pluginterfaces/base/ibstream.h"
#include "pluginterfaces/vst/ivsthostapplication.h"

#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#endif
#include "pluginterfaces/base/ustring.h"
#include "pluginterfaces/vst/ivstevents.h"
#include "pluginterfaces/vst/ivstprocesscontext.h"

using namespace Steinberg;
using namespace Steinberg::Vst;

namespace suonatore {

namespace {

/** The plugin's log, beside the sessions (never written from the audio thread). */
void writeLog (const std::string& line)
{
	static std::mutex lock;
	std::lock_guard<std::mutex> g (lock);
	namespace fs = std::filesystem;
	std::error_code ec;
	const fs::path folder = fs::u8path (sessionsFolder ()).parent_path () / "logs";
	fs::create_directories (folder, ec);
	std::ofstream f (folder / "plugin.log", std::ios::app);
	std::time_t now = std::time (nullptr);
	char stamp[32];
	std::strftime (stamp, sizeof stamp, "%Y-%m-%d %H:%M:%S", std::localtime (&now));
	f << stamp << " " << line << "\n";
}

std::string utf8 (const TChar* s)
{
	std::string out;
	for (; s && *s; ++s)
	{
		const uint32_t c = static_cast<uint16_t> (*s);
		if (c < 0x80)
			out += static_cast<char> (c);
		else if (c < 0x800)
		{
			out += static_cast<char> (0xC0 | (c >> 6));
			out += static_cast<char> (0x80 | (c & 0x3F));
		}
		else
		{
			out += static_cast<char> (0xE0 | (c >> 12));
			out += static_cast<char> (0x80 | ((c >> 6) & 0x3F));
			out += static_cast<char> (0x80 | (c & 0x3F));
		}
	}
	return out;
}

/** The program the plugin runs in (the DAW's), in UTF-8; empty where it cannot be told. */
std::string hostProgram ()
{
#ifdef _WIN32
	wchar_t buf[32768];
	const DWORD n = GetModuleFileNameW (nullptr, buf, static_cast<DWORD> (std::size (buf)));
	if (n == 0 || n >= std::size (buf))
		return {};
	const int size = WideCharToMultiByte (CP_UTF8, 0, buf, static_cast<int> (n), nullptr, 0, nullptr, nullptr);
	std::string out (static_cast<size_t> (size), '\0');
	WideCharToMultiByte (CP_UTF8, 0, buf, static_cast<int> (n), out.data (), size, nullptr, nullptr);
	return out;
#else
	return {};
#endif
}

} // namespace

Plugin::Plugin ()
{
	out.reserve (Player::MaxOut);
}

Plugin::~Plugin () = default;

tresult PLUGIN_API Plugin::initialize (FUnknown* context)
{
	tresult r = SingleComponentEffect::initialize (context);
	if (r != kResultOk)
		return r;
	// The sound comes from the instrument after this one; the output is there because a DAW wants an
	// instrument to have one, and stays silent.
	addAudioOutput (STR16 ("Silent"), SpeakerArr::kStereo);
	addEventInput (STR16 ("MIDI In"), 16);
	addEventOutput (STR16 ("The part"), 16);
	link = std::make_unique<Link> (slot, writeLog);
	// The DAW: its name, as it gives it, and its program — the plugin runs inside it.
	std::string hostName;
	if (FUnknownPtr<IHostApplication> host {context})
	{
		String128 name = {};
		if (host->getName (name) == kResultOk)
			hostName = utf8 (name);
	}
	link->setHost (hostName, hostProgram ());
	return kResultOk;
}

tresult PLUGIN_API Plugin::terminate ()
{
	link.reset ();
	return SingleComponentEffect::terminate ();
}

tresult PLUGIN_API Plugin::setActive (TBool state)
{
	if (!state)
	{
		out.clear ();
		player.silence (out);
		out.clear ();
	}
	return SingleComponentEffect::setActive (state);
}

tresult PLUGIN_API Plugin::setupProcessing (ProcessSetup& setup)
{
	sampleRate = setup.sampleRate > 0 ? setup.sampleRate : 44100;
	return SingleComponentEffect::setupProcessing (setup);
}

tresult PLUGIN_API Plugin::canProcessSampleSize (int32 size)
{
	return size == kSample32 || size == kSample64 ? kResultTrue : kResultFalse;
}

tresult PLUGIN_API Plugin::setBusArrangements (SpeakerArrangement*, int32 numIns, SpeakerArrangement* outputs, int32 numOuts)
{
	return numIns == 0 && numOuts == 1 && outputs[0] == SpeakerArr::kStereo ? kResultTrue : kResultFalse;
}

tresult PLUGIN_API Plugin::process (ProcessData& data)
{
	// Silence on every output.
	for (int32 b = 0; b < data.numOutputs; ++b)
	{
		auto& bus = data.outputs[b];
		for (int32 c = 0; c < bus.numChannels; ++c)
		{
			if (data.symbolicSampleSize == kSample32 && bus.channelBuffers32 && bus.channelBuffers32[c])
				std::fill_n (bus.channelBuffers32[c], data.numSamples, 0.f);
			else if (data.symbolicSampleSize == kSample64 && bus.channelBuffers64 && bus.channelBuffers64[c])
				std::fill_n (bus.channelBuffers64[c], data.numSamples, 0.0);
		}
		bus.silenceFlags = (1ull << bus.numChannels) - 1;
	}
	const ProcessContext* ctx = data.processContext;
	const bool known = ctx && (ctx->state & ProcessContext::kProjectTimeMusicValid) && (ctx->state & ProcessContext::kTempoValid);
	const bool playing = known && (ctx->state & ProcessContext::kPlaying);
	const double q = known ? ctx->projectTimeMusic : 0;
	const double bpm = known ? ctx->tempo : 120;
	if (link && known)
	{
		const bool sig = (ctx->state & ProcessContext::kTimeSigValid) != 0;
		link->setTransport (playing, q, bpm, sig ? ctx->timeSigNumerator : 4, sig ? ctx->timeSigDenominator : 4);
	}
	out.clear ();
	player.block (slot.load (), playing, q, bpm / 60.0 / sampleRate, data.numSamples, out);
	if (IEventList* events = data.outputEvents)
	{
		for (auto& e : out)
		{
			Event ev {};
			ev.busIndex = 0;
			ev.sampleOffset = e.offset;
			ev.ppqPosition = q;
			if (e.kind == MidiOut::Kind::On)
			{
				ev.type = Event::kNoteOnEvent;
				ev.noteOn.channel = e.ch;
				ev.noteOn.pitch = e.key;
				ev.noteOn.velocity = e.vel / 127.f;
				ev.noteOn.noteId = -1;
			}
			else if (e.kind == MidiOut::Kind::Off)
			{
				ev.type = Event::kNoteOffEvent;
				ev.noteOff.channel = e.ch;
				ev.noteOff.pitch = e.key;
				ev.noteOff.velocity = 0.f;
				ev.noteOff.noteId = -1;
			}
			else
			{
				ev.type = Event::kLegacyMIDICCOutEvent;
				ev.midiCCOut.controlNumber = e.key;
				ev.midiCCOut.channel = static_cast<int8> (e.ch);
				ev.midiCCOut.value = static_cast<int8> (e.vel);
				ev.midiCCOut.value2 = 0;
			}
			events->addEvent (ev);
		}
	}
	return kResultOk;
}

// The state: the track (the .lys, the score, the part) and the last part told, as JSON — so a DAW's
// project plays its notes even when VS Code is not open (Lily# docs/daw-link-design.md §5, §10.4).
tresult PLUGIN_API Plugin::getState (IBStream* state)
{
	if (!state || !link)
		return kResultFalse;
	const TrackRef t = link->track ();
	const Snapshot* s = slot.load ();
	std::string text = "{\"suonatore\":1,\"path\":" + json::quote (t.path) + ",\"score\":" + json::quote (t.score) +
	                   ",\"part\":" + json::quote (t.part) + ",\"snapshot\":" + (s && !s->message.empty () ? s->message : std::string ("null")) + "}";
	int32 written = 0;
	return state->write (text.data (), static_cast<int32> (text.size ()), &written);
}

tresult PLUGIN_API Plugin::setState (IBStream* state)
{
	if (!state || !link)
		return kResultFalse;
	std::string text;
	char buf[16 * 1024];
	for (;;)
	{
		int32 got = 0;
		if (state->read (buf, sizeof buf, &got) != kResultOk || got <= 0)
			break;
		text.append (buf, static_cast<size_t> (got));
	}
	json::Value v;
	if (!json::parse (text, v) || v["suonatore"].num () != 1)
		return kResultFalse;
	link->setTrack ({v["path"].str (), v["score"].str (), v["part"].str ()});
	const json::Value& snap = v["snapshot"];
	if (snap.isObject ())
	{
		// The part as the project saved it, played until the session tells a newer one.
		const size_t at = text.find ("\"snapshot\":");
		std::string message = at == std::string::npos ? std::string () : text.substr (at + 11, text.size () - (at + 11) - 1);
		auto next = std::make_unique<Snapshot> ();
		if (snapshotOf (snap, message, *next))
			slot.publish (std::move (next));
	}
	return kResultOk;
}

tresult PLUGIN_API Plugin::setChannelContextInfos (IAttributeList* list)
{
	if (!list || !link)
		return kResultFalse;
	TChar name[256] = {};
	if (list->getString (ChannelContext::kChannelNameKey, name, sizeof name) == kResultTrue)
		link->setTrackName (utf8 (name));
	return kResultTrue;
}

} // namespace suonatore
