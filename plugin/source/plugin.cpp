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
#include "pluginterfaces/vst/ivstparameterchanges.h"

#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#endif
#include "pluginterfaces/base/ustring.h"
#include "pluginterfaces/vst/ivstevents.h"
#include "pluginterfaces/vst/ivstmidicontrollers.h"
#include "pluginterfaces/vst/ivstprocesscontext.h"

using namespace Steinberg;
using namespace Steinberg::Vst;

namespace suonatore {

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

namespace {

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
	// The part sounds here through the preview's sound font (sound.h), and goes out as MIDI too — for an
	// instrument after it, with the Sound parameter off.
	addAudioOutput (STR16 ("Sound"), SpeakerArr::kStereo);
	addEventInput (STR16 ("MIDI In"), 16);
	addEventOutput (STR16 ("The part"), 16);
	parameters.addParameter (STR16 ("Sound"), nullptr, 1, 1, ParameterInfo::kCanAutomate, SoundParam);
	loader = std::thread ([this] { loadFonts (); });
	link = std::make_unique<Link> (slot, writeLog, [this] (const std::string& type, const json::Value& m) { heard (type, m); });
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
	{
		std::lock_guard<std::mutex> g (loadLock);
		loaderStop = true;
	}
	loadWake.notify_all ();
	if (loader.joinable ())
		loader.join ();
	return SingleComponentEffect::terminate ();
}

void Plugin::heard (const std::string& type, const json::Value& m)
{
	if (type == "sound" && m["soundFont"].isString ())
		wantFont (m["soundFont"].string);
	else if (type == "audio" && m["file"].isString ())
		wantClip (m["file"].string, m["at"].num ());
	else if (type == "tempo")
	{
		auto map = std::make_unique<TempoMap> ();
		if (tempoOf (m, *map))
			tempo.publish (std::move (map));
	}
}

void Plugin::wantClip (const std::string& file, double at)
{
	{
		std::lock_guard<std::mutex> g (loadLock);
		if (file == clipWanted && at == clipAt)
			return;
		clipWanted = file;
		clipAt = at;
		clipLoaded.clear (); // (the same file sung again: read anew)
	}
	loadWake.notify_all ();
}

void Plugin::wantFont (const std::string& path)
{
	{
		std::lock_guard<std::mutex> g (loadLock);
		if (path == fontWanted)
			return;
		fontWanted = path;
	}
	loadWake.notify_all ();
}

// The font is read here, not on the audio thread nor the link's: a compressed one takes seconds. The track
// plays with the synth it has (or none) meanwhile.
void Plugin::loadFonts ()
{
	std::unique_lock<std::mutex> lock (loadLock);
	int jumpsTold = 0;
	bool heldTold = false;
	for (;;)
	{
		const bool woken = loadWake.wait_for (lock, std::chrono::seconds (2),
		                                      [this] { return loaderStop || fontWanted != fontLoaded || clipWanted != clipLoaded; });
		if (loaderStop)
			return;
		// The jumps the player took (a loop, a seek — or a mistake): in the log, every two seconds at most.
		if (const int jumps = player.jumps.load (std::memory_order_acquire); jumps != jumpsTold)
		{
			char line[160];
			// (and the cycle the DAW said then, if any: whether a cycle turned past its end was told — 2026-11-29)
			std::snprintf (line, sizeof line, "] a jump from q %.3f to q %.3f (%d in all; the cycle told %.3f to %.3f)", player.jumpFrom.load (), player.jumpTo.load (), jumps, cycleToldStart.load (), cycleToldEnd.load ());
			writeLog ("[" + (link ? link->partName () : std::string ("?")) + line);
			jumpsTold = jumps;
		}
		// The synth still sounding a second after the DAW stopped: a note held for ever, said once while it lasts.
		if (const int held = heldVoices.load (std::memory_order_relaxed); held > 0 && !heldTold)
		{
			writeLog ("[" + (link ? link->partName () : std::string ("?")) + "] stopped, yet the synth sounds " + std::to_string (held) + " voice(s) (notes begun "
			          + std::to_string (onsToSynth.load ()) + ", ended " + std::to_string (offsToSynth.load ()) + ", blocks of no samples " + std::to_string (emptyBlocks.load ())
			          + ", blocks with no buffer " + std::to_string (unwrittenBlocks.load ()) + ", the loudest stopped " + std::to_string (static_cast<int> (std::lround (20 * std::log10 (stoppedPeak.load () + 1e-9f)))) + " dBFS)");
			heldTold = true;
		}
		else if (held == 0)
			heldTold = false;
		if (!woken)
			continue;
		if (clipWanted != clipLoaded)
		{
			// A voice: its WAV, read here (a few MB), then handed to the audio thread.
			const std::string file = clipWanted;
			const double at = clipAt;
			clipLoaded = file;
			lock.unlock ();
			auto next = std::make_unique<Clip> ();
			std::string why;
			if (readWav (file, *next, why))
			{
				next->at = at;
				writeLog ("[voice] " + file + " from " + std::to_string (at) + " s, " + std::to_string (next->left.size () / next->rate) + " s long");
				clip.publish (std::move (next));
			}
			else
				writeLog ("[voice] " + why);
			lock.lock ();
			continue;
		}
		const std::string path = fontWanted;
		fontLoaded = path;
		lock.unlock ();
		std::string why;
		auto font = path.empty () ? nullptr : loadFont (path, why);
		if (font)
		{
			auto next = std::make_unique<Synth> (font, path);
			next->prepare (sampleRate, maxBlock);
			synth.publish (std::move (next));
			writeLog ("[sound] " + path);
		}
		else if (!path.empty ())
			writeLog ("[sound] " + why);
		lock.lock ();
	}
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
	maxBlock = setup.maxSamplesPerBlock > 0 ? setup.maxSamplesPerBlock : 4096;
	// (not processing now: the synth it has may be set up for the new rate here)
	if (Synth* s = synth.load ())
		s->prepare (sampleRate, maxBlock);
	return SingleComponentEffect::setupProcessing (setup);
}

tresult PLUGIN_API Plugin::canProcessSampleSize (int32 size)
{
	return size == kSample32 ? kResultTrue : kResultFalse;   // (the synth renders 32-bit floats)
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
		const bool looping = (ctx->state & ProcessContext::kCycleActive) != 0 && ctx->cycleEndMusic > ctx->cycleStartMusic;
		const double nowMs = std::chrono::duration<double, std::milli> (std::chrono::system_clock::now ().time_since_epoch ()).count ();
		const bool cyc = (ctx->state & ProcessContext::kCycleActive) != 0;
		const double lead = ahead.block (playing, nowMs, sampleRate > 0 ? data.numSamples / sampleRate : 0, q, q + bpm / 60.0 * (sampleRate > 0 ? data.numSamples / sampleRate : 0),
		                                 cyc ? ctx->cycleStartMusic : 0, cyc ? ctx->cycleEndMusic : 0);
		link->setTransport (playing, q, bpm, sig ? ctx->timeSigNumerator : 4, sig ? ctx->timeSigDenominator : 4,
		                    looping ? ctx->cycleStartMusic : 0, looping ? ctx->cycleEndMusic : 0, lead);
	}
	out.clear ();
	// A block across the cycle's end: the part after it plays from the cycle's start (cycleSplit).
	const double qps = bpm / 60.0 / sampleRate;
	const bool cycle = known && (ctx->state & ProcessContext::kCycleActive) != 0;
	cycleToldStart.store (cycle ? ctx->cycleStartMusic : -1, std::memory_order_relaxed);
	cycleToldEnd.store (cycle ? ctx->cycleEndMusic : -1, std::memory_order_relaxed);
	const int split = cycleSplit (q, qps, data.numSamples, playing && cycle, cycle ? ctx->cycleStartMusic : 0, cycle ? ctx->cycleEndMusic : 0);
	const Snapshot* playingSnap = slot.load ();
	player.block (playingSnap, playing, q, qps, split, out);
	if (split < data.numSamples)
		// (from the cycle's start itself: the less than a sample past it that the split leaves would step over a
		// note on the start — a note at q is played from a block that starts at or before it)
		player.block (playingSnap, playing, ctx->cycleStartMusic, qps, data.numSamples - split, out, split);
	if (IEventList* events = data.outputEvents)
	{
		for (auto& e : out)
		{
			if (e.kind == MidiOut::Kind::AllOff)
				continue;   // (the synth's alone: the notes' own ends went out already)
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
				// A pedal or a controller: its number and value; a program change (an expression map's): VST3's
				// kCtrlProgramChange, the program its value.
				const bool program = e.kind == MidiOut::Kind::Program;
				ev.type = Event::kLegacyMIDICCOutEvent;
				ev.midiCCOut.controlNumber = static_cast<uint8> (program ? kCtrlProgramChange : e.key);
				ev.midiCCOut.channel = static_cast<int8> (e.ch);
				ev.midiCCOut.value = static_cast<int8> (program ? e.key : e.vel);
				ev.midiCCOut.value2 = 0;
			}
			events->addEvent (ev);
		}
	}

	// The Sound parameter: its last value in this block.
	if (IParameterChanges* changes = data.inputParameterChanges)
		for (int32 i = 0; i < changes->getParameterCount (); ++i)
			if (IParamValueQueue* queue = changes->getParameterData (i); queue && queue->getParameterId () == SoundParam)
			{
				int32 offset;
				ParamValue value;
				if (queue->getPoint (queue->getPointCount () - 1, offset, value) == kResultTrue)
					soundOn.store (value > 0.5);
			}
	Synth* s = synth.load ();
	const bool on = soundOn.load ();
	// Turned off: no note struck from then on, the notes sounding rung to their ends (owner's decision 2026-12-02 — a part handed
	// to its VST3 sound as the score plays: a held note sounds on to its end in the sound font, the next from the instrument).
	if (s && soundWasOn && !on)
		draining = true;
	if (on)
		draining = false;
	soundWasOn = on;
	const bool out32 = data.numOutputs > 0 && data.outputs[0].numChannels >= 2 && data.symbolicSampleSize == kSample32 && data.outputs[0].channelBuffers32;
	// The part through the sound font, the events at their samples (it writes the buffer; the voice is added after).
	// The events always reach the synth, the sound written only where there is a buffer to write: a block with none (no
	// samples — REAPER hands such blocks as its play starts again) took the notes' ends from the player and gave them to
	// no one, and the synth held them for ever (owner's report 2026-11-29: Play pressed again and again, the bass held
	// one strange note).
	const bool writes = out32 && data.numSamples > 0 && data.numSamples <= maxBlock;
	if (s && (on || draining) && (writes || !out.empty ()))
	{
		if (const Snapshot* snap = slot.load ())
			s->program (snap->program);
		float* left = writes ? data.outputs[0].channelBuffers32[0] : nullptr;
		float* right = writes ? data.outputs[0].channelBuffers32[1] : nullptr;
		int at = 0;
		for (auto& e : out)
		{
			if (writes && e.offset > at)
			{
				s->render (left + at, right + at, e.offset - at);
				at = e.offset;
			}
			if (e.kind == MidiOut::Kind::AllOff)
				s->silence ();
			else if (e.kind == MidiOut::Kind::On)
			{
				if (!on)
					continue;   // (draining: no new note)
				s->noteOn (e.ch, e.key, e.vel);
				onsToSynth.fetch_add (1, std::memory_order_relaxed);
			}
			else if (e.kind == MidiOut::Kind::Off)
			{
				s->noteOff (e.ch, e.key);
				offsToSynth.fetch_add (1, std::memory_order_relaxed);
			}
			else
				s->pedal (e.ch, e.vel);
		}
		if (writes)
		{
			if (at < data.numSamples)
				s->render (left + at, right + at, data.numSamples - at);
			data.outputs[0].silenceFlags = 0;
		}
		if (draining && s->voices () == 0)
			draining = false;
	}
	else if (writes && !on)
	{
		// Off and rung out: silence written, not what the buffer held — Suonatore Host hears it beside the part's instrument.
		std::fill_n (data.outputs[0].channelBuffers32[0], data.numSamples, 0.f);
		std::fill_n (data.outputs[0].channelBuffers32[1], data.numSamples, 0.f);
		data.outputs[0].silenceFlags = 3;
	}
	if (data.numSamples <= 0)
		emptyBlocks.fetch_add (1, std::memory_order_relaxed);
	else if (!writes)
		unwrittenBlocks.fetch_add (1, std::memory_order_relaxed);
	stoppedFor = playing ? 0 : stoppedFor + (sampleRate > 0 ? data.numSamples / sampleRate : 0);
	if (!playing && stoppedFor > 1.0 && writes && s && on)
	{
		float pk = 0;
		for (int i = 0; i < data.numSamples; ++i)
			pk = std::max (pk, std::abs (data.outputs[0].channelBuffers32[0][i]));
		stoppedPeak.store (pk, std::memory_order_relaxed);
	}
	heldVoices.store (s && stoppedFor > 1.0 ? s->voices () : 0, std::memory_order_relaxed);
	// A voice's track: its WAV where the DAW is — the place in quarters put in the score's seconds. Sung at the
	// score's tempo, it cannot follow another: while the DAW's tempo is not the score's here, it is silent (faded
	// in 10 ms, no click) rather than torn at every block (owner's decision 2026-11-29; VS Code says why).
	if (on && out32 && playing)
		if (const Clip* c = clip.load (); c)
			if (const TempoMap* map = tempo.load (); map)
			{
				const float agreed = map->agrees (q, bpm) ? VoiceGain : 0.f;
				const float step = static_cast<float> (VoiceGain / (0.01 * sampleRate));
				const double now = map->secondsAt (q);
				float target = agreed, preTarget = 0.f;
				double preAt = now;
				// The DAW looping: the round's end faded VoiceTailS early — the next syllable's consonant, sung before its beat,
				// came before the next round's first one, レ heard as セ (owner's report 2026-11-29, REAPER, bars 1-3) — and,
				// a loop from the score's 0, the next round's first consonant sung that long before the turn, as the preview
				// does (from inside the score, what lies before the start is the syllable before, not the consonant).
				if (cycle && ctx->cycleEndMusic > ctx->cycleStartMusic && q < ctx->cycleEndMusic)
				{
					const double toTurn = map->secondsAt (ctx->cycleEndMusic) - now;
					if (toTurn < VoiceTailS)
					{
						target = 0.f;
						if (ctx->cycleStartMusic <= 1e-6)
						{
							preTarget = agreed;
							preAt = map->secondsAt (ctx->cycleStartMusic) - toTurn;
						}
					}
				}
				float* l = data.outputs[0].channelBuffers32[0];
				float* r = data.outputs[0].channelBuffers32[1];
				playClip (*c, now, sampleRate, l, r, data.numSamples, voiceGain, target, step);
				if (preTarget > 0.f || voicePreGain > 0.f)
					playClip (*c, preAt, sampleRate, l, r, data.numSamples, voicePreGain, preTarget, step);
				data.outputs[0].silenceFlags = 0;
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
	std::string font, voice;
	double voiceAt = 0;
	{
		std::lock_guard<std::mutex> g (loadLock);
		font = fontWanted;
		voice = clipWanted;
		voiceAt = clipAt;
	}
	char at[32];
	std::snprintf (at, sizeof at, "%.6f", voiceAt);
	const std::string map = link->tempoMessage ();
	std::string text = "{\"suonatore\":1,\"path\":" + json::quote (t.path) + ",\"score\":" + json::quote (t.score) +
	                   ",\"part\":" + json::quote (t.part) + ",\"sound\":" + (soundOn.load () ? "true" : "false") +
	                   ",\"soundFont\":" + json::quote (font) + ",\"voice\":{\"file\":" + json::quote (voice) + ",\"at\":" + at + "}" +
	                   ",\"tempo\":" + (map.empty () ? std::string ("null") : map) + ",\"snapshot\":" + (s && !s->message.empty () ? s->message : std::string ("null")) + "}";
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
	// The sound as the project saved it (absent: on), and its font, read now — VS Code may not be open.
	const bool on = !v["sound"].isBool () || v["sound"].boolean;
	soundOn.store (on);
	setParamNormalized (SoundParam, on ? 1.0 : 0.0);
	if (!v["soundFont"].str ().empty ())
		wantFont (v["soundFont"].str ());
	// A voice's track: its WAV and the tempo map it is placed by, as saved.
	if (!v["voice"]["file"].str ().empty ())
		wantClip (v["voice"]["file"].str (), v["voice"]["at"].num ());
	if (v["tempo"].isObject ())
		heard ("tempo", v["tempo"]);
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
