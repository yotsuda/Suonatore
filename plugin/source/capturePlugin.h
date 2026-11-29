// Suonatore Capture (capture.h): an effect for the DAW's output that passes the sound through untouched and, asked by
// the extension, writes it from a quarter to a quarter. One component (processor and controller together).
#pragma once

#include <atomic>
#include <condition_variable>
#include <mutex>
#include <string>
#include <thread>

#include "public.sdk/source/vst/vstsinglecomponenteffect.h"

#include "capture.h"

namespace suonatore {

class CapturePlugin : public Steinberg::Vst::SingleComponentEffect
{
public:
	CapturePlugin () = default;
	~CapturePlugin () override = default;

	static Steinberg::FUnknown* createInstance (void*) { return static_cast<Steinberg::Vst::IAudioProcessor*> (new CapturePlugin); }

	Steinberg::tresult PLUGIN_API initialize (Steinberg::FUnknown* context) override;
	Steinberg::tresult PLUGIN_API terminate () override;
	Steinberg::tresult PLUGIN_API setupProcessing (Steinberg::Vst::ProcessSetup& setup) override;
	Steinberg::tresult PLUGIN_API canProcessSampleSize (Steinberg::int32 size) override;
	Steinberg::tresult PLUGIN_API process (Steinberg::Vst::ProcessData& data) override;
	Steinberg::tresult PLUGIN_API setBusArrangements (Steinberg::Vst::SpeakerArrangement* inputs, Steinberg::int32 numIns,
	                                                  Steinberg::Vst::SpeakerArrangement* outputs, Steinberg::int32 numOuts) override;

private:
	void watch ();

	Recorder recorder;
	std::atomic<double> sampleRate {44100};
	std::mutex lock;
	std::condition_variable wake;
	bool stopping = false;
	std::thread watcher;
};

} // namespace suonatore
