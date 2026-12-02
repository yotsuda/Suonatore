// Suonatore in a DAW's track (Lily# docs/daw-link-design.md, Suonatore docs/DESIGN.md): an instrument
// that makes no sound itself — it plays its part of the Lily# score as MIDI, at the DAW's place in quarter
// notes, to the instrument after it. One component (processor and controller together).
#pragma once

#include <atomic>
#include <condition_variable>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

#include "pluginterfaces/vst/ivstchannelcontextinfo.h"
#include "public.sdk/source/vst/vstsinglecomponenteffect.h"

#include "link.h"
#include "player.h"
#include "audio.h"
#include "sound.h"

namespace suonatore {

/** The plugin's log, beside the sessions (never written from the audio thread). */
void writeLog (const std::string& line);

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

	/** The parameter that turns the plugin's own sound on and off (off: MIDI alone, for an instrument after it). */
	static constexpr Steinberg::Vst::ParamID SoundParam = 0;

private:
	SnapshotSlot slot;
	std::unique_ptr<Link> link;
	Player player;
	std::vector<MidiOut> out;
	double sampleRate = 44100;
	int maxBlock = 4096;

	// The sound (sound.h): the font wanted, read by a thread of its own, the synth handed to the audio thread.
	SynthSlot synth;
	std::atomic<bool> soundOn {true};
	std::atomic<double> cycleToldStart {-1}, cycleToldEnd {-1};
	// For the log: the synth still sounding a second after the DAW stopped (heldVoices), the notes begun and ended in
	// the synth, the blocks of no samples — when a note is held for ever (2026-11-29, REAPER's Play pressed again).
	std::atomic<int> heldVoices {0}, onsToSynth {0}, offsToSynth {0}, emptyBlocks {0};
	// …and whether it is heard (2026-11-30: said after Cubase's Stop on the parts not in the score, and only those): the
	// loudest sample stopped, and the blocks handed with no buffer to write (the synth not rendered, its voices not run on).
	std::atomic<float> stoppedPeak {0};
	std::atomic<int> unwrittenBlocks {0};
	double stoppedFor = 0;   // seconds the DAW has been stopped (the audio thread's)
	Ahead ahead;             // how far ahead of what is heard the DAW computes (the audio thread's)   // the DAW's cycle in the last block (-1: none), for the log
	bool soundWasOn = true;            // (the audio thread's)
	bool draining = false;             // (the audio thread's: the sound turned off, its notes sounding rung to their ends)
	std::mutex loadLock;
	std::condition_variable loadWake;
	std::string fontWanted, fontLoaded;
	// A voice's track (audio.h): the voice's WAV and where it starts, and Lily#'s tempo map to place it by.
	Slot<Clip> clip;
	Slot<TempoMap> tempo;
	std::string clipWanted, clipLoaded;
	double clipAt = 0;
	float voiceGain = VoiceGain;       // (the audio thread's: 0 while the DAW's tempo is not the score's)
	float voicePreGain = 0.f;          // (the audio thread's: the next round's first consonant, sung before the DAW's loop turns)
	void wantClip (const std::string& file, double at);
	void heard (const std::string& type, const json::Value& m);
	bool loaderStop = false;
	std::thread loader;
	void wantFont (const std::string& path);
	void loadFonts ();
};

} // namespace suonatore
