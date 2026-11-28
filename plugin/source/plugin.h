// Suonatore in a DAW's track (Lily# docs/daw-link-design.md, Suonatore docs/DESIGN.md): an instrument
// that makes no sound itself — it plays its part of the Lily# score as MIDI, at the DAW's place in quarter
// notes, to the instrument after it. One component (processor and controller together).
#pragma once

#include <memory>
#include <vector>

#include "pluginterfaces/vst/ivstchannelcontextinfo.h"
#include "public.sdk/source/vst/vstsinglecomponenteffect.h"

#include "link.h"
#include "player.h"

namespace suonatore {

class Plugin : public Steinberg::Vst::SingleComponentEffect, public Steinberg::Vst::ChannelContext::IInfoListener
{
public:
	Plugin ();
	~Plugin () override;

	static Steinberg::FUnknown* createInstance (void*) { return static_cast<Steinberg::Vst::IAudioProcessor*> (new Plugin); }

	Steinberg::tresult PLUGIN_API initialize (Steinberg::FUnknown* context) override;
	Steinberg::tresult PLUGIN_API terminate () override;
	Steinberg::tresult PLUGIN_API setActive (Steinberg::TBool state) override;
	Steinberg::tresult PLUGIN_API setupProcessing (Steinberg::Vst::ProcessSetup& setup) override;
	Steinberg::tresult PLUGIN_API canProcessSampleSize (Steinberg::int32 size) override;
	Steinberg::tresult PLUGIN_API process (Steinberg::Vst::ProcessData& data) override;
	Steinberg::tresult PLUGIN_API setState (Steinberg::IBStream* state) override;
	Steinberg::tresult PLUGIN_API getState (Steinberg::IBStream* state) override;
	Steinberg::tresult PLUGIN_API setBusArrangements (Steinberg::Vst::SpeakerArrangement* inputs, Steinberg::int32 numIns,
	                                                  Steinberg::Vst::SpeakerArrangement* outputs, Steinberg::int32 numOuts) override;

	// The DAW's name for the track: the part, when the state names none.
	Steinberg::tresult PLUGIN_API setChannelContextInfos (Steinberg::Vst::IAttributeList* list) override;

	OBJ_METHODS (Plugin, SingleComponentEffect)
	DEFINE_INTERFACES
		DEF_INTERFACE (Steinberg::Vst::ChannelContext::IInfoListener)
	END_DEFINE_INTERFACES (SingleComponentEffect)
	REFCOUNT_METHODS (SingleComponentEffect)

private:
	SnapshotSlot slot;
	std::unique_ptr<Link> link;
	Player player;
	std::vector<MidiOut> out;
	double sampleRate = 44100;
};

} // namespace suonatore
