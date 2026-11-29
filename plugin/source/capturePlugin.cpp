#include "capturePlugin.h"

#include <algorithm>
#include <chrono>
#include <cstdio>
#include <filesystem>
#include <vector>

#include "pluginterfaces/vst/ivstprocesscontext.h"

#include "json.h"
#include "plugin.h"

using namespace Steinberg;
using namespace Steinberg::Vst;

namespace suonatore {

tresult PLUGIN_API CapturePlugin::initialize (FUnknown* context)
{
	tresult r = SingleComponentEffect::initialize (context);
	if (r != kResultOk)
		return r;
	addAudioInput (STR16 ("In"), SpeakerArr::kStereo);
	addAudioOutput (STR16 ("Out"), SpeakerArr::kStereo);
	watcher = std::thread ([this] { watch (); });
	return kResultOk;
}

tresult PLUGIN_API CapturePlugin::terminate ()
{
	{
		std::lock_guard<std::mutex> g (lock);
		stopping = true;
	}
	wake.notify_all ();
	if (watcher.joinable ())
		watcher.join ();
	return SingleComponentEffect::terminate ();
}

tresult PLUGIN_API CapturePlugin::setupProcessing (ProcessSetup& setup)
{
	sampleRate.store (setup.sampleRate > 0 ? setup.sampleRate : 44100);
	return SingleComponentEffect::setupProcessing (setup);
}

tresult PLUGIN_API CapturePlugin::canProcessSampleSize (int32 size)
{
	return size == kSample32 ? kResultTrue : kResultFalse;
}

tresult PLUGIN_API CapturePlugin::setBusArrangements (SpeakerArrangement* inputs, int32 numIns, SpeakerArrangement* outputs, int32 numOuts)
{
	return numIns == 1 && numOuts == 1 && inputs[0] == SpeakerArr::kStereo && outputs[0] == SpeakerArr::kStereo ? kResultTrue : kResultFalse;
}

tresult PLUGIN_API CapturePlugin::process (ProcessData& data)
{
	const int n = data.numSamples;
	const float* inL = nullptr;
	const float* inR = nullptr;
	if (data.numInputs > 0 && data.inputs[0].numChannels >= 2 && data.inputs[0].channelBuffers32)
	{
		inL = data.inputs[0].channelBuffers32[0];
		inR = data.inputs[0].channelBuffers32[1];
	}
	// The sound through, untouched.
	if (data.numOutputs > 0 && data.outputs[0].channelBuffers32)
	{
		auto& out = data.outputs[0];
		for (int32 c = 0; c < out.numChannels; ++c)
		{
			float* o = out.channelBuffers32[c];
			const float* i = c == 0 ? inL : c == 1 ? inR : nullptr;
			if (!o || n <= 0)
				continue;
			if (i && i != o)
				std::copy_n (i, n, o);
			else if (!i)
				std::fill_n (o, n, 0.f);
		}
		out.silenceFlags = data.numInputs > 0 ? data.inputs[0].silenceFlags : 0;
	}
	const ProcessContext* ctx = data.processContext;
	const bool known = ctx && (ctx->state & ProcessContext::kProjectTimeMusicValid) && (ctx->state & ProcessContext::kTempoValid);
	const double rate = sampleRate.load (std::memory_order_relaxed);
	if (known)
		recorder.block ((ctx->state & ProcessContext::kPlaying) != 0, ctx->projectTimeMusic, ctx->tempo / 60.0 / rate, inL, inR, n);
	else
		recorder.block (false, 0, 1, inL, inR, n);
	return kResultOk;
}

// The request and the status (capture.h), the samples drained into the WAV: a thread of its own, never the audio thread.
void CapturePlugin::watch ()
{
	const std::string folder = captureFolder ();
	std::string current;   // the id this effect records
	WavWriter wav;
	std::vector<float> buf;
	auto lastStatus = std::chrono::steady_clock::now ();
	int tick = 0;
	std::unique_lock<std::mutex> g (lock);
	while (!stopping)
	{
		wake.wait_for (g, std::chrono::milliseconds (50));
		if (stopping)
			break;
		g.unlock ();
		// The request, five times a second.
		if (++tick % 4 == 0)
		{
			CaptureRequest req;
			const bool there = readCaptureRequest (folder, req);
			if (!current.empty () && (!there || req.id != current || req.cancel))
				recorder.cancel ();
			else if (current.empty () && there && !req.cancel && recorder.state () == Recorder::State::Idle && claimCapture (folder, req.id))
			{
				current = req.id;
				if (wav.open (req.file, sampleRate.load ()))
				{
					recorder.arm (req.from, req.to);
					writeCaptureStatus (folder, current, "{\"state\":\"waiting\",\"q\":" + std::to_string (req.from) + "}");
					writeLog ("[capture] " + current + ": waiting to record q " + std::to_string (req.from) + " to " + std::to_string (req.to) + " into " + req.file);
				}
				else
				{
					writeCaptureStatus (folder, current, "{\"state\":\"failed\",\"why\":\"file\",\"q\":0}");
					writeLog ("[capture] " + current + ": could not write " + req.file);
					current.clear ();
				}
			}
		}
		if (!current.empty ())
		{
			buf.clear ();
			const size_t got = recorder.drain (buf);
			wav.write (buf, got);
			const auto s = recorder.state ();
			const auto now = std::chrono::steady_clock::now ();
			char q[32];
			std::snprintf (q, sizeof q, "%.4f", recorder.at ());
			if (s == Recorder::State::Done)
			{
				buf.clear ();
				wav.write (buf, recorder.drain (buf));
				const bool whole = wav.close ();
				writeCaptureStatus (folder, current, whole ? std::string ("{\"state\":\"done\",\"q\":") + q + "}" : std::string ("{\"state\":\"failed\",\"why\":\"file\",\"q\":") + q + "}");
				writeLog ("[capture] " + current + (whole ? ": done" : ": the WAV could not be written whole"));
				recorder.reset ();
				current.clear ();
			}
			else if (s == Recorder::State::Failed)
			{
				wav.discard ();
				writeCaptureStatus (folder, current, std::string ("{\"state\":\"failed\",\"why\":") + json::quote (whyText (recorder.why ())) + ",\"q\":" + q + "}");
				writeLog (std::string ("[capture] ") + current + ": failed (" + whyText (recorder.why ()) + ") at q " + q);
				recorder.reset ();
				current.clear ();
			}
			else if (now - lastStatus > std::chrono::milliseconds (250))
			{
				writeCaptureStatus (folder, current, std::string ("{\"state\":\"") + (s == Recorder::State::Recording ? "recording" : "waiting") + "\",\"q\":" + q + "}");
				lastStatus = now;
			}
		}
		g.lock ();
	}
	g.unlock ();
	if (!current.empty ())
	{
		wav.discard ();
		writeCaptureStatus (folder, current, "{\"state\":\"failed\",\"why\":\"closed\",\"q\":0}");
	}
}

} // namespace suonatore
