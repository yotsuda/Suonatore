#include "plug.h"

#include <algorithm>
#include <cctype>
#include <filesystem>
#include <fstream>
#include <map>
#include <mutex>

#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <knownfolders.h>
#include <shlobj.h>

#include "public.sdk/source/common/memorystream.h"
#include "public.sdk/source/vst/vstpresetfile.h"
#include "pluginterfaces/vst/ivstmidicontrollers.h"
#include "pluginterfaces/vst/ivstunits.h"

using namespace Steinberg;
using namespace Steinberg::Vst;

namespace suonatore::host {

namespace {

std::mutex modulesLock;
std::map<std::string, VST3::Hosting::Module::Ptr> modules;

bool isInstrument (const VST3::Hosting::ClassInfo& c)
{
	return c.category () == kVstAudioEffectClass && c.subCategoriesString ().find ("Instrument") != std::string::npos;
}

std::string lower (std::string s)
{
	std::transform (s.begin (), s.end (), s.begin (), [] (unsigned char c) { return static_cast<char> (std::tolower (c)); });
	return s;
}

std::string bytes (MemoryStream& s)
{
	return std::string (s.getData (), static_cast<size_t> (s.getSize ()));
}

} // namespace

VST3::Hosting::Module::Ptr moduleAt (const std::string& path, std::string& error)
{
	std::lock_guard<std::mutex> g (modulesLock);
	if (auto it = modules.find (path); it != modules.end ())
		return it->second;
	auto m = VST3::Hosting::Module::create (path, error);
	if (m)
		modules[path] = m;
	return m;
}

void releaseModules ()
{
	std::lock_guard<std::mutex> g (modulesLock);
	modules.clear ();
}

std::vector<InstrumentInfo> scanInstruments (std::vector<std::string>& problems)
{
	std::vector<InstrumentInfo> found;
	for (auto& path : VST3::Hosting::Module::getModulePaths ())
	{
		const std::string name = lower (path);
		if (name.find ("suonatore") != std::string::npos)
			continue;
		std::string error;
		auto m = moduleAt (path, error);
		if (!m)
		{
			problems.push_back (path + ": " + error);
			continue;
		}
		for (auto& c : m->getFactory ().classInfos ())
			if (isInstrument (c))
				found.push_back ({path, c.ID ().toString (), c.name (), c.vendor (), c.subCategoriesString ()});
	}
	return found;
}

std::unique_ptr<Plug> Plug::load (const std::string& path, const std::string& uid, double rate, int maxBlock, std::string& error)
{
	auto m = moduleAt (path, error);
	if (!m)
		return nullptr;
	auto factory = m->getFactory ();
	const auto wanted = uid.empty () ? VST3::Optional<VST3::UID> {} : VST3::UID::fromString (uid);
	const VST3::Hosting::ClassInfo* info = nullptr;
	const auto classes = factory.classInfos ();
	for (auto& c : classes)
		if (c.category () == kVstAudioEffectClass && (wanted ? c.ID () == *wanted : isInstrument (c)))
		{
			info = &c;
			break;
		}
	if (!info)
	{
		error = "no " + std::string (uid.empty () ? "instrument" : "class " + uid) + " in " + path;
		return nullptr;
	}
	std::unique_ptr<Plug> p (new Plug);
	p->module = m;
	p->modulePath = path;
	p->className = info->name ();
	p->vendorName = info->vendor ();
	p->classId = info->ID ();
	p->provider = owned (new PlugProvider (factory, *info, true));
	if (!p->provider->initialize ())
	{
		error = p->className + " could not be started";
		return nullptr;
	}
	p->component = p->provider->getComponentPtr ();
	p->edit = p->provider->getControllerPtr ();
	p->processor = U::cast<IAudioProcessor> (p->component);
	if (!p->component || !p->processor)
	{
		error = p->className + " has no audio processor";
		return nullptr;
	}
	if (p->edit)
		p->edit->setComponentHandler (p.get ());

	// The buses: the first audio output (stereo) and the first event input and output; the rest off.
	auto& c = *p->component;
	for (int32 i = 0; i < c.getBusCount (kAudio, kInput); ++i)
		c.activateBus (kAudio, kInput, i, false);
	for (int32 i = 0; i < c.getBusCount (kAudio, kOutput); ++i)
		c.activateBus (kAudio, kOutput, i, i == 0);
	for (int32 i = 0; i < c.getBusCount (kEvent, kInput); ++i)
		c.activateBus (kEvent, kInput, i, i == 0);
	for (int32 i = 0; i < c.getBusCount (kEvent, kOutput); ++i)
		c.activateBus (kEvent, kOutput, i, i == 0);
	{
		std::vector<SpeakerArrangement> ins (static_cast<size_t> (c.getBusCount (kAudio, kInput)), SpeakerArr::kStereo);
		std::vector<SpeakerArrangement> outs (static_cast<size_t> (c.getBusCount (kAudio, kOutput)), SpeakerArr::kStereo);
		p->processor->setBusArrangements (ins.data (), static_cast<int32> (ins.size ()), outs.data (), static_cast<int32> (outs.size ()));
	}

	// The controller told the component's state (a fresh one's: its defaults), as a DAW does.
	if (p->edit)
	{
		MemoryStream s;
		if (c.getState (&s) == kResultOk)
		{
			s.seek (0, IBStream::kIBSeekSet, nullptr);
			p->edit->setComponentState (&s);
		}
	}

	// The MIDI controllers it maps to parameters, channel by channel (the pedal, an expression map's controllers and program
	// changes — on the channel a sound moves its notes to, too).
	p->ccParam.assign (16 * kCountCtrlNumber, kNoParamId);
	if (auto mapping = U::cast<IMidiMapping> (p->edit))
		for (int16 ch = 0; ch < 16; ++ch)
			for (int16 cc = 0; cc < kCountCtrlNumber; ++cc)
			{
				ParamID id = kNoParamId;
				if (mapping->getMidiControllerAssignment (0, ch, cc, id) == kResultTrue)
					p->ccParam[static_cast<size_t> (ch * kCountCtrlNumber + cc)] = id;
			}

	ProcessSetup setup {processMode, kSample32, maxBlock, rate};
	if (p->processor->setupProcessing (setup) != kResultOk)
	{
		error = p->className + " refused the set-up (" + std::to_string (static_cast<int> (rate)) + " Hz, 32-bit)";
		return nullptr;
	}
	p->data.prepare (c, maxBlock, kSample32);
	p->data.inputEvents = &p->inEvents;
	p->data.outputEvents = &p->outEvents;
	p->data.inputParameterChanges = &p->inParams;
	p->data.processContext = &p->context;
	p->data.processMode = processMode;
	if (c.setActive (true) != kResultOk)
	{
		error = p->className + " could not be made active";
		return nullptr;
	}
	p->active = true;
	p->processor->setProcessing (true);
	return p;
}

Plug::~Plug ()
{
	if (active)
	{
		processor->setProcessing (false);
		component->setActive (false);
	}
	if (edit)
		edit->setComponentHandler (nullptr);
	data.unprepare ();
	processor = nullptr;
	component = nullptr;
	edit = nullptr;
	provider = nullptr;   // (terminates the plugin; the module stays loaded for the next)
}

std::string Plug::uid () const
{
	return classId.toString ();
}

bool Plug::getState (std::string& componentState, std::string& controllerState)
{
	MemoryStream a;
	if (component->getState (&a) != kResultOk)
		return false;
	componentState = bytes (a);
	controllerState.clear ();
	if (edit)
	{
		MemoryStream b;
		if (edit->getState (&b) == kResultOk)
			controllerState = bytes (b);
	}
	return true;
}

void Plug::setState (const std::string& componentState, const std::string& controllerState)
{
	if (!componentState.empty ())
	{
		MemoryStream a (const_cast<char*> (componentState.data ()), static_cast<TSize> (componentState.size ()));
		component->setState (&a);
		if (edit)
		{
			MemoryStream again (const_cast<char*> (componentState.data ()), static_cast<TSize> (componentState.size ()));
			edit->setComponentState (&again);
		}
	}
	if (edit && !controllerState.empty ())
	{
		MemoryStream b (const_cast<char*> (controllerState.data ()), static_cast<TSize> (controllerState.size ()));
		edit->setState (&b);
	}
}

void Plug::process (const BlockTime& t, double rate, int samples)
{
	context = {};
	context.state = ProcessContext::kTempoValid | ProcessContext::kProjectTimeMusicValid | ProcessContext::kTimeSigValid |
	                ProcessContext::kBarPositionValid | ProcessContext::kContTimeValid;
	if (t.playing)
		context.state |= ProcessContext::kPlaying;
	if (t.cycle)
		context.state |= ProcessContext::kCycleActive | ProcessContext::kCycleValid;
	context.sampleRate = rate;
	context.projectTimeSamples = static_cast<TSamples> (t.samples);
	context.continousTimeSamples = static_cast<TSamples> (t.samples);
	context.projectTimeMusic = t.q;
	context.barPositionMusic = t.bar;
	context.cycleStartMusic = t.cycleStart;
	context.cycleEndMusic = t.cycleEnd;
	context.tempo = t.bpm;
	context.timeSigNumerator = t.num;
	context.timeSigDenominator = t.den;
	fromWindow.transferChangesTo (inParams);
	data.numSamples = samples;
	outEvents.clear ();
	// (silence where it writes none: Suonatore with its sound off writes nothing, and it is heard beside the part's instrument)
	for (int32 b = 0; b < data.numOutputs; ++b)
		for (int32 c = 0; c < data.outputs[b].numChannels; ++c)
			if (float* p = data.outputs[b].channelBuffers32 ? data.outputs[b].channelBuffers32[c] : nullptr)
				std::fill_n (p, samples, 0.f);
	processor->process (data);
	inEvents.clear ();
	inParams.clearQueue ();
}

float* Plug::left () const
{
	return data.numOutputs > 0 && data.outputs[0].numChannels > 0 ? data.outputs[0].channelBuffers32[0] : nullptr;
}

float* Plug::right () const
{
	return data.numOutputs > 0 && data.outputs[0].numChannels > 1 ? data.outputs[0].channelBuffers32[1] : left ();
}

void Plug::controller (int channel, int number, int value, int offset)
{
	if (channel < 0 || channel > 15 || number < 0 || number >= kCountCtrlNumber)
		return;
	const ParamID id = ccParam[static_cast<size_t> (channel * kCountCtrlNumber + number)];
	if (id == kNoParamId)
		return;
	// A program change (an expression map's: kCtrlProgramChange) goes to its parameter by its steps — program 5 of 32 is 5/32 —
	// a controller by 0–127.
	double normalized = value / 127.0;
	if (number == kCtrlProgramChange && edit)
		for (int32 i = 0, n = edit->getParameterCount (); i < n; ++i)
		{
			ParameterInfo info {};
			if (edit->getParameterInfo (i, info) == kResultOk && info.id == id)
			{
				if (info.stepCount > 0)
					normalized = std::clamp (value / static_cast<double> (info.stepCount), 0.0, 1.0);
				break;
			}
		}
	int32 index = 0;
	if (IParamValueQueue* q = inParams.addParameterData (id, index))
		q->addPoint (offset, normalized, index);
}

std::string Plug::presetClass () const
{
	char buf[40] {};
	FUID::fromTUID (classId.data ()).toString (buf);
	return buf;
}

bool Plug::savePreset (std::string& out)
{
	MemoryStream s;
	if (!PresetFile::savePreset (&s, FUID::fromTUID (classId.data ()), component, edit))
		return false;
	out = bytes (s);
	return true;
}

bool Plug::loadPreset (const std::string& in)
{
	MemoryStream s (const_cast<char*> (in.data ()), static_cast<TSize> (in.size ()));
	return PresetFile::loadPreset (&s, FUID::fromTUID (classId.data ()), component, edit);
}

namespace {

std::filesystem::path knownFolder (REFKNOWNFOLDERID id)
{
	PWSTR p = nullptr;
	std::filesystem::path out;
	if (SUCCEEDED (SHGetKnownFolderPath (id, 0, nullptr, &p)))
		out = p;
	CoTaskMemFree (p);
	return out;
}

std::string utf8Path (const std::filesystem::path& p)
{
	const auto s = p.u8string ();
	return std::string (reinterpret_cast<const char*> (s.data ()), s.size ());
}

/** A file name's characters Windows refuses, as _. */
std::string safe (std::string s)
{
	for (auto& c : s)
		if (static_cast<unsigned char> (c) < 32 || std::string ("<>:\"/\\|?*").find (c) != std::string::npos)
			c = '_';
	return s;
}

} // namespace

std::vector<PresetInfo> presetsOf (const std::string& presetClass)
{
	namespace fs = std::filesystem;
	std::vector<PresetInfo> found;
	std::vector<std::string> names;
	for (auto id : {&FOLDERID_Documents, &FOLDERID_RoamingAppData, &FOLDERID_ProgramData})
	{
		const fs::path root = knownFolder (*id) / L"VST3 Presets";
		std::error_code ec;
		if (!fs::is_directory (root, ec))
			continue;
		for (auto it = fs::recursive_directory_iterator (root, fs::directory_options::skip_permission_denied, ec); !ec && it != fs::recursive_directory_iterator (); it.increment (ec))
		{
			if (!it->is_regular_file (ec) || lower (it->path ().extension ().string ()) != ".vstpreset")
				continue;
			// The header: "VST3", a version (4 bytes), the class in 32 hex digits.
			char head[40] {};
			std::ifstream f (it->path (), std::ios::binary);
			if (!f.read (head, sizeof head) || std::string (head, 4) != "VST3")
				continue;
			if (lower (std::string (head + 8, 32)) != lower (presetClass))
				continue;
			const auto stem = it->path ().stem ().u8string ();
			std::string name (reinterpret_cast<const char*> (stem.data ()), stem.size ());
			if (std::find (names.begin (), names.end (), name) != names.end ())
				continue;
			names.push_back (name);
			found.push_back ({name, utf8Path (it->path ())});
		}
	}
	std::sort (found.begin (), found.end (), [] (auto& a, auto& b) { return lower (a.name) < lower (b.name); });
	return found;
}

std::string presetFolder (const std::string& vendor, const std::string& plugin)
{
	return utf8Path (knownFolder (FOLDERID_Documents) / L"VST3 Presets" / std::filesystem::u8path (safe (vendor)) / std::filesystem::u8path (safe (plugin)));
}

std::string Plug::programsJson ()
{
	auto utf8 = [] (const TChar* s) {
		std::string out;
		for (; s && *s; ++s)
		{
			const uint32_t c = static_cast<uint16_t> (*s);
			if (c < 0x80) out += static_cast<char> (c);
			else if (c < 0x800) { out += static_cast<char> (0xC0 | (c >> 6)); out += static_cast<char> (0x80 | (c & 0x3F)); }
			else { out += static_cast<char> (0xE0 | (c >> 12)); out += static_cast<char> (0x80 | ((c >> 6) & 0x3F)); out += static_cast<char> (0x80 | (c & 0x3F)); }
		}
		return out;
	};
	auto quote = [] (const std::string& s) {
		std::string o = "\"";
		for (char c : s) { if (c == '"' || c == '\\') o += '\\'; if (static_cast<unsigned char> (c) >= 32) o += c; }
		return o + "\"";
	};
	std::string lists = "[";
	if (auto units = U::cast<IUnitInfo> (edit))
	{
		for (int32 i = 0; i < units->getProgramListCount (); ++i)
		{
			ProgramListInfo info {};
			if (units->getProgramListInfo (i, info) != kResultOk)
				continue;
			std::string names;
			for (int32 p = 0; p < info.programCount; ++p)
			{
				String128 n {};
				units->getProgramName (info.id, p, n);
				names += std::string (p ? "," : "") + quote (utf8 (n));
			}
			lists += std::string (lists.size () > 1 ? "," : "") + "{\"id\":" + std::to_string (info.id) + ",\"name\":" + quote (utf8 (info.name)) +
			         ",\"count\":" + std::to_string (info.programCount) + ",\"programs\":[" + names + "]}";
		}
	}
	lists += "]";
	std::string params = "[";
	if (edit)
		for (int32 i = 0; i < edit->getParameterCount (); ++i)
		{
			ParameterInfo info {};
			if (edit->getParameterInfo (i, info) != kResultOk)
				continue;
			const std::string title = utf8 (info.title);
			std::string lowerTitle = title;
			std::transform (lowerTitle.begin (), lowerTitle.end (), lowerTitle.begin (), [] (unsigned char c) { return static_cast<char> (std::tolower (c)); });
			if ((info.flags & ParameterInfo::kIsProgramChange) || lowerTitle.find ("program") != std::string::npos || lowerTitle.find ("preset") != std::string::npos
			    || lowerTitle.find ("name") != std::string::npos)
			{
				String128 shown {};
				edit->getParamStringByValue (info.id, edit->getParamNormalized (info.id), shown);
				params += std::string (params.size () > 1 ? "," : "") + "{\"id\":" + std::to_string (info.id) + ",\"title\":" + quote (title) +
				          ",\"steps\":" + std::to_string (info.stepCount) + ",\"unit\":" + std::to_string (info.unitId) + ",\"shown\":" + quote (utf8 (shown)) + "}";
			}
		}
	params += "]";
	return "{\"lists\":" + lists + ",\"programChange\":" + params + ",\"parameters\":" + std::to_string (edit ? edit->getParameterCount () : 0) + "}";
}

IPlugView* Plug::createView ()
{
	return edit ? edit->createView (ViewType::kEditor) : nullptr;
}

tresult PLUGIN_API Plug::performEdit (ParamID id, ParamValue value)
{
	fromWindow.addChange (id, value, 0);
	return kResultOk;
}

tresult PLUGIN_API Plug::queryInterface (const TUID iid, void** obj)
{
	if (FUnknownPrivate::iidEqual (iid, IComponentHandler::iid) || FUnknownPrivate::iidEqual (iid, FUnknown::iid))
	{
		*obj = static_cast<IComponentHandler*> (this);
		return kResultTrue;
	}
	*obj = nullptr;
	return kNoInterface;
}

} // namespace suonatore::host
