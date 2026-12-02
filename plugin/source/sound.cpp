#include "sound.h"

#include <algorithm>
#include <atomic>
#include <chrono>
#include <filesystem>
#include <map>
#include <thread>
#include <vector>   // (and the two before it: tsf.h decodes a .sf3's samples on several threads)

// stb_vorbis first: TinySoundFont reads a .sf3's compressed samples with it.
#define STB_VORBIS_HEADER_ONLY
#include "../third_party/stb_vorbis.c"
#define TSF_IMPLEMENTATION
#include "../third_party/tsf.h"
#undef STB_VORBIS_HEADER_ONLY
#include "../third_party/stb_vorbis.c"

namespace suonatore {

namespace {
std::mutex fontsLock;
std::map<std::string, std::weak_ptr<tsf>> fonts;

long long nowMs ()
{
	using namespace std::chrono;
	return duration_cast<milliseconds> (steady_clock::now ().time_since_epoch ()).count ();
}
} // namespace

std::shared_ptr<tsf> loadFont (const std::string& path, std::string& why)
{
	std::lock_guard<std::mutex> g (fontsLock);
	if (auto kept = fonts[path].lock ())
		return kept;
	std::error_code ec;
	const auto file = std::filesystem::u8path (path);
	if (!std::filesystem::exists (file, ec))
	{
		why = "no sound font at " + path;
		return nullptr;
	}
	auto ext = file.extension ().string ();
	std::transform (ext.begin (), ext.end (), ext.begin (), [] (unsigned char c) { return static_cast<char> (std::tolower (c)); });
	if (ext != ".sf2" && ext != ".sf3")
	{
		why = "a sound font of a kind it does not read (" + ext + "): .sf2 or .sf3";
		return nullptr;
	}
	tsf* f = nullptr;
#ifdef _WIN32
	// (a path in UTF-8 opened as Windows wants it)
	FILE* fp = _wfopen (file.wstring ().c_str (), L"rb");
	if (fp)
	{
		struct tsf_stream stream = {fp, (int (*) (void*, void*, unsigned int)) & tsf_stream_stdio_read, (int (*) (void*, unsigned int)) & tsf_stream_stdio_skip};
		f = tsf_load (&stream);
		fclose (fp);
	}
#else
	f = tsf_load_filename (path.c_str ());
#endif
	if (!f)
	{
		why = "the sound font could not be read: " + path;
		return nullptr;
	}
	std::shared_ptr<tsf> font (f, [] (tsf* p) { tsf_close (p); });
	fonts[path] = font;
	return font;
}

Synth::Synth (std::shared_ptr<tsf> font, std::string path) : master (std::move (font)), file (std::move (path))
{
	voice = tsf_copy (master.get ());
	// Voices taken now, not while it plays (a note on would grow the list on the audio thread).
	tsf_set_max_voices (voice, 96);
}

Synth::~Synth ()
{
	if (voice)
		tsf_close (voice);
}

void Synth::prepare (double sampleRate, int maxBlock)
{
	tsf_set_output (voice, TSF_STEREO_INTERLEAVED, static_cast<int> (sampleRate), TrackGainDb);
	interleaved.assign (static_cast<size_t> (std::max (1, maxBlock)) * 2, 0.f);
	for (int ch = 0; ch < 16; ++ch)
		tsf_channel_set_pitchrange (voice, ch, 2.0f);
	lastProgram = -2;
}

void Synth::program (int p)
{
	if (p == lastProgram)
		return;
	lastProgram = p;
	for (int ch = 0; ch < 16; ++ch)
		tsf_channel_set_presetnumber (voice, ch, ch == 9 ? 0 : std::clamp (p, 0, 127), ch == 9 ? 1 : 0);
}

void Synth::noteOn (int ch, int key, int vel) { tsf_channel_note_on (voice, ch, key, vel / 127.f); }
void Synth::noteOff (int ch, int key) { tsf_channel_note_off (voice, ch, key); }
void Synth::pedal (int ch, int value) { tsf_channel_midi_control (voice, ch, 64, value); }
void Synth::silence () { tsf_note_off_all (voice); }
int Synth::voices () const { return tsf_active_voice_count (voice); }

void Synth::render (float* left, float* right, int n)
{
	int done = 0;
	const int room = static_cast<int> (interleaved.size () / 2);
	while (done < n)
	{
		const int step = std::min (room, n - done);
		tsf_render_float (voice, interleaved.data (), step, 0);
		for (int i = 0; i < step; ++i)
		{
			left[done + i] = interleaved[2 * i];
			right[done + i] = interleaved[2 * i + 1];
		}
		done += step;
	}
}

SynthSlot::~SynthSlot ()
{
	delete current.load ();
	for (auto& [_, s] : retired)
		delete s;
}

void SynthSlot::publish (std::unique_ptr<Synth> next)
{
	Synth* old = current.exchange (next.release (), std::memory_order_acq_rel);
	std::lock_guard<std::mutex> g (retiredLock);
	const long long now = nowMs ();
	std::erase_if (retired, [&] (auto& r) {
		if (now - r.first < 5000)
			return false;
		delete r.second;
		return true;
	});
	if (old)
		retired.emplace_back (now, old);
}

} // namespace suonatore
