// The host's tracks and their mix (docs/host-design.md): per part, Suonatore playing it — and, when the part has
// an instrument, that instrument fed with Suonatore's MIDI. The tracks change on the main thread; the device's
// thread renders them, and only swaps under a lock it never waits for.
#pragma once

#include <array>
#include <atomic>
#include <memory>
#include <mutex>
#include <string>
#include <vector>

#include "plug.h"
#include "transport.h"

namespace suonatore::host {

struct Track
{
	std::string part;
	bool muted = false;
	std::unique_ptr<Plug> suonatore;
	std::unique_ptr<Plug> instrument;
	std::array<bool, 128> sounding {};   // the instrument's notes on (let go when it is taken away)
	std::atomic<float> peak {0};         // the loudest sample since it was last asked (`level`)
	// A note heard as its sound is chosen (`audition`): the key asked for (-1: none) and how long; the device's thread
	// plays it into the instrument and lets it go.
	std::atomic<int> auditionKey {-1}, auditionMs {600};
	int auditionNote = -1;
	double auditionLeft = 0;   // samples
};

class Engine
{
public:
	static constexpr int Block = 256;

	Transport transport;

	void setRate (double r) { rate = r; }
	double sampleRate () const { return rate; }

	/** The tracks as they now are; the old ones handed back to be torn down off the device's thread. */
	std::vector<std::unique_ptr<Track>> swap (std::vector<std::unique_ptr<Track>> next);
	/** Something done to the tracks while the device's thread is held off (short: no loading inside). */
	template <typename F>
	void with (F f)
	{
		std::lock_guard<std::mutex> g (lock);
		f (tracks);
	}

	/** The device's block: interleaved stereo. */
	void render (float* out, int frames);

	/** The loudest sample of the mix since it was last asked, and how many blocks the tracks were held off. */
	float takePeak () { return peak.exchange (0); }
	int heldOff () const { return skipped.load (); }

private:
	void renderBlock (float* out, int frames);

	std::mutex lock;
	std::vector<std::unique_ptr<Track>> tracks;
	double rate = 48000;
	std::atomic<float> peak {0};
	std::atomic<int> skipped {0};
};

} // namespace suonatore::host
