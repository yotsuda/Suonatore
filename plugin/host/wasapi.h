// The sound card, through WASAPI's shared mode (docs/host-design.md): a thread of its own that asks for blocks of
// stereo float samples as the device's buffer empties. No library: Windows has it all.
#pragma once

#include <atomic>
#include <functional>
#include <string>
#include <thread>

namespace suonatore::host {

class Device
{
public:
	/** Fills `frames` frames of interleaved stereo floats (left, right, …). On the device's thread. */
	using Render = std::function<void (float* interleaved, int frames)>;

	~Device () { stop (); }

	/** Opens the default output and starts asking for blocks of `block` frames; false (and `error`) when it cannot. */
	bool start (int block, Render render, std::string& error);
	void stop ();

	double rate () const { return sampleRate.load (); }
	/** The time from a block written to its sound (the device's buffer and its own latency), ms. */
	double latencyMs () const { return latency.load (); }

private:
	void run (int block);

	Render render;
	std::thread thread;
	std::atomic<bool> stopping {false};
	std::atomic<int> state {0};   // 0 starting, 1 running, -1 failed
	std::string failure;
	std::atomic<double> sampleRate {0}, latency {0};
};

} // namespace suonatore::host
