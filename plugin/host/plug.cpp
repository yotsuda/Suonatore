#include "plug.h"

#include <algorithm>
#include <cctype>
#include <map>
#include <mutex>

#include "public.sdk/source/common/memorystream.h"
#include "pluginterfaces/vst/ivstmidicontrollers.h"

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
				found.push_back ({path, c.ID ().toString (), c.name (), c.vendor ()});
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

	// The MIDI controllers it maps to parameters (the pedal, and whatever L5 sends later).
	p->ccParam.assign (kCountCtrlNumber, kNoParamId);
	if (auto mapping = U::cast<IMidiMapping> (p->edit))
		for (int16 cc = 0; cc < kCountCtrlNumber; ++cc)
		{
			ParamID id = kNoParamId;
			if (mapping->getMidiControllerAssignment (0, 0, cc, id) == kResultTrue)
				p->ccParam[static_cast<size_t> (cc)] = id;
		}

	ProcessSetup setup {kRealtime, kSample32, maxBlock, rate};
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

void Plug::controller (int number, int value, int offset)
{
	if (number < 0 || number >= static_cast<int> (ccParam.size ()) || ccParam[static_cast<size_t> (number)] == kNoParamId)
		return;
	int32 index = 0;
	if (IParamValueQueue* q = inParams.addParameterData (ccParam[static_cast<size_t> (number)], index))
		q->addPoint (offset, value / 127.0, index);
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
