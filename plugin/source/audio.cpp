#include "audio.h"

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <filesystem>
#include <fstream>

namespace suonatore {

namespace {
uint32_t u32 (const unsigned char* p) { return p[0] | (p[1] << 8) | (p[2] << 16) | (static_cast<uint32_t> (p[3]) << 24); }
uint16_t u16 (const unsigned char* p) { return static_cast<uint16_t> (p[0] | (p[1] << 8)); }
} // namespace

bool readWav (const std::string& path, Clip& out, std::string& why)
{
	std::ifstream f (std::filesystem::u8path (path), std::ios::binary);
	if (!f)
	{
		why = "no voice at " + path;
		return false;
	}
	std::vector<unsigned char> b ((std::istreambuf_iterator<char> (f)), std::istreambuf_iterator<char> ());
	if (b.size () < 12 || std::memcmp (b.data (), "RIFF", 4) != 0 || std::memcmp (b.data () + 8, "WAVE", 4) != 0)
	{
		why = "not a WAV: " + path;
		return false;
	}
	int format = 0, channels = 0, bits = 0;
	uint32_t rate = 0;
	const unsigned char* data = nullptr;
	size_t dataSize = 0;
	for (size_t at = 12; at + 8 <= b.size ();)
	{
		const uint32_t size = u32 (&b[at + 4]);
		const size_t body = at + 8;
		if (body + size > b.size () && std::memcmp (&b[at], "data", 4) != 0)
			break;
		if (std::memcmp (&b[at], "fmt ", 4) == 0 && size >= 16)
		{
			format = u16 (&b[body]);
			channels = u16 (&b[body + 2]);
			rate = u32 (&b[body + 4]);
			bits = u16 (&b[body + 14]);
			if (format == 0xFFFE && size >= 26)
				format = u16 (&b[body + 24]); // WAVE_FORMAT_EXTENSIBLE: the sub-format's first two bytes
		}
		else if (std::memcmp (&b[at], "data", 4) == 0)
		{
			data = &b[body];
			dataSize = std::min<size_t> (size, b.size () - body);
		}
		at = body + size + (size & 1);
	}
	const bool pcm = format == 1 && (bits == 16 || bits == 24 || bits == 32);
	const bool flt = format == 3 && bits == 32;
	if (!data || channels < 1 || rate == 0 || !(pcm || flt))
	{
		why = "a WAV of a kind it does not read (format " + std::to_string (format) + ", " + std::to_string (bits) + " bit): " + path;
		return false;
	}
	const int bytes = bits / 8;
	const size_t frames = dataSize / (static_cast<size_t> (bytes) * channels);
	out.file = path;
	out.rate = rate;
	out.left.resize (frames);
	out.right.resize (frames);
	auto sample = [&] (const unsigned char* p) -> float {
		if (flt)
		{
			float v;
			std::memcpy (&v, p, 4);
			return v;
		}
		if (bits == 16)
			return static_cast<int16_t> (u16 (p)) / 32768.f;
		if (bits == 24)
			return static_cast<int32_t> ((p[0] << 8) | (p[1] << 16) | (static_cast<uint32_t> (p[2]) << 24)) / 2147483648.f;
		return static_cast<int32_t> (u32 (p)) / 2147483648.f;
	};
	for (size_t i = 0; i < frames; ++i)
	{
		const unsigned char* p = data + i * bytes * channels;
		out.left[i] = sample (p);
		out.right[i] = channels > 1 ? sample (p + bytes) : out.left[i];
	}
	return true;
}

double TempoMap::secondsAt (double q) const
{
	if (rows.empty ())
		return q * 0.5; // 120 bpm
	double s = 0, fromQ = 0, bpm = rows.front ().second;
	for (auto& [rq, rbpm] : rows)
	{
		if (rq >= q)
			break;
		if (rq > fromQ)
		{
			s += (rq - fromQ) * 60.0 / bpm;
			fromQ = rq;
		}
		bpm = rbpm;
	}
	return s + (q - fromQ) * 60.0 / bpm;
}

double TempoMap::bpmAt (double q) const
{
	double bpm = rows.empty () ? 120 : rows.front ().second;
	for (auto& [rq, rbpm] : rows)
	{
		if (rq > q + 1e-9)
			break;
		bpm = rbpm;
	}
	return bpm;
}

bool TempoMap::agrees (double q, double dawBpm) const
{
	for (double at : {q, q + 0.05, q - 0.05})
		if (std::abs (bpmAt (at) - dawBpm) <= 0.05)
			return true;
	return false;
}

bool tempoOf (const json::Value& m, TempoMap& out)
{
	if (m["type"].str () != "tempo" || !m["tempo"].isArray ())
		return false;
	out.rows.clear ();
	for (auto& r : m["tempo"].array)
		if (r.isArray () && r.at (0).isNumber () && r.at (1).isNumber () && r.at (1).number > 0)
			out.rows.emplace_back (r.at (0).number, r.at (1).number);
	std::stable_sort (out.rows.begin (), out.rows.end (), [] (auto& a, auto& b) { return a.first < b.first; });
	return true;
}

void playClip (const Clip& clip, double seconds, double sampleRate, float* left, float* right, int n,
               float& gain, float target, float gainStep)
{
	const double step = clip.rate / sampleRate;
	double pos = (seconds - clip.at) * clip.rate;
	const double last = static_cast<double> (clip.left.size ()) - 1;
	for (int i = 0; i < n; ++i, pos += step)
	{
		gain = gain < target ? std::min (target, gain + gainStep) : std::max (target, gain - gainStep);
		if (pos < 0 || pos >= last || gain <= 0.f)
			continue;
		const size_t k = static_cast<size_t> (pos);
		const float t = static_cast<float> (pos - static_cast<double> (k));
		left[i] += (clip.left[k] + (clip.left[k + 1] - clip.left[k]) * t) * gain;
		right[i] += (clip.right[k] + (clip.right[k + 1] - clip.right[k]) * t) * gain;
	}
}

} // namespace suonatore
