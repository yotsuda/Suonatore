#include "capture.h"

#include <algorithm>
#include <cmath>
#include <filesystem>
#include <fstream>
#include <sstream>

#include "json.h"
#include "link.h"

namespace suonatore {

namespace fs = std::filesystem;

Recorder::Recorder (size_t ringFrames) : ring (ringFrames * 2), frames (ringFrames) {}

void Recorder::arm (double from, double to)
{
	fromQ.store (from, std::memory_order_relaxed);
	toQ.store (to, std::memory_order_relaxed);
	atQ.store (from, std::memory_order_relaxed);
	whyNow.store (static_cast<int> (Why::None), std::memory_order_relaxed);
	st.store (static_cast<int> (State::Waiting), std::memory_order_release);
}

void Recorder::cancel ()
{
	int s = st.load (std::memory_order_acquire);
	if (s == static_cast<int> (State::Waiting) || s == static_cast<int> (State::Recording))
	{
		whyNow.store (static_cast<int> (Why::Cancelled), std::memory_order_relaxed);
		st.compare_exchange_strong (s, static_cast<int> (State::Failed), std::memory_order_acq_rel);
	}
}

void Recorder::reset ()
{
	st.store (static_cast<int> (State::Idle), std::memory_order_release);
	tail.store (head.load (std::memory_order_acquire), std::memory_order_release);
}

void Recorder::fail (Why w, double q)
{
	atQ.store (q, std::memory_order_relaxed);
	whyNow.store (static_cast<int> (w), std::memory_order_relaxed);
	st.store (static_cast<int> (State::Failed), std::memory_order_release);
}

bool Recorder::push (const float* left, const float* right, int from, int to)
{
	const size_t h = head.load (std::memory_order_relaxed);
	const size_t t = tail.load (std::memory_order_acquire);
	const size_t n = static_cast<size_t> (std::max (0, to - from));
	if (h - t + n > frames)
		return false;
	for (size_t i = 0; i < n; ++i)
	{
		const size_t k = ((h + i) % frames) * 2;
		ring[k] = left ? left[from + i] : 0.f;
		ring[k + 1] = right ? right[from + i] : (left ? left[from + i] : 0.f);
	}
	head.store (h + n, std::memory_order_release);
	return true;
}

void Recorder::block (bool playing, double q, double qps, const float* left, const float* right, int n)
{
	const State s = state ();
	if ((s != State::Waiting && s != State::Recording) || n <= 0 || qps <= 0)
		return;
	const double from = fromQ.load (std::memory_order_relaxed), to = toQ.load (std::memory_order_relaxed);
	const double end = q + n * qps;
	int first = 0;
	if (s == State::Waiting)
	{
		if (!playing)
			return;
		// Played from somewhere past the start: not what was asked (the start would be missing).
		if (q > from + Slack)
		{
			fail (Why::NotFromStart, q);
			return;
		}
		if (end <= from)
			return;   // (before it yet: a pre-roll, a count-in)
		first = std::clamp (static_cast<int> (std::lround ((from - q) / qps)), 0, n);
		st.store (static_cast<int> (State::Recording), std::memory_order_release);
	}
	else
	{
		if (!playing)
		{
			fail (Why::Stopped, expected);
			return;
		}
		if (std::abs (q - expected) > Slack)
		{
			fail (Why::Jumped, expected);
			return;
		}
	}
	int last = n;
	const bool done = end >= to;
	if (done)
		last = std::clamp (static_cast<int> (std::lround ((to - q) / qps)), first, n);
	if (!push (left, right, first, last))
	{
		fail (Why::Overrun, q);
		return;
	}
	expected = end;
	atQ.store (done ? to : end, std::memory_order_relaxed);
	if (done)
		st.store (static_cast<int> (State::Done), std::memory_order_release);
}

size_t Recorder::drain (std::vector<float>& out)
{
	const size_t t = tail.load (std::memory_order_relaxed);
	const size_t h = head.load (std::memory_order_acquire);
	for (size_t i = t; i < h; ++i)
	{
		const size_t k = (i % frames) * 2;
		out.push_back (ring[k]);
		out.push_back (ring[k + 1]);
	}
	tail.store (h, std::memory_order_release);
	return h - t;
}

const char* whyText (Recorder::Why w)
{
	switch (w)
	{
	case Recorder::Why::Stopped: return "stopped";
	case Recorder::Why::Jumped: return "jumped";
	case Recorder::Why::NotFromStart: return "notFromStart";
	case Recorder::Why::Overrun: return "overrun";
	case Recorder::Why::Cancelled: return "cancelled";
	default: return "";
	}
}

namespace {

std::string u8 (const fs::path& p)
{
	const auto s = p.u8string ();
	return std::string (s.begin (), s.end ());
}

void put32 (std::FILE* f, uint32_t v)
{
	const unsigned char b[4] = {static_cast<unsigned char> (v), static_cast<unsigned char> (v >> 8), static_cast<unsigned char> (v >> 16), static_cast<unsigned char> (v >> 24)};
	std::fwrite (b, 1, 4, f);
}
void put16 (std::FILE* f, uint16_t v)
{
	const unsigned char b[2] = {static_cast<unsigned char> (v), static_cast<unsigned char> (v >> 8)};
	std::fwrite (b, 1, 2, f);
}

std::FILE* openFile (const std::string& path, const wchar_t* wmode, const char* mode)
{
#ifdef _WIN32
	(void) mode;
	return _wfopen (fs::u8path (path).wstring ().c_str (), wmode);
#else
	(void) wmode;
	return std::fopen (path.c_str (), mode);
#endif
}

} // namespace

WavWriter::~WavWriter ()
{
	if (file)
		close ();
}

bool WavWriter::open (const std::string& path, double sampleRate)
{
	std::error_code ec;
	fs::create_directories (fs::u8path (path).parent_path (), ec);
	file = openFile (path, L"wb", "wb");
	if (!file)
		return false;
	name = path;
	dataBytes = 0;
	ok = true;
	const uint32_t rate = static_cast<uint32_t> (std::lround (sampleRate));
	std::fwrite ("RIFF", 1, 4, file);
	put32 (file, 0);
	std::fwrite ("WAVEfmt ", 1, 8, file);
	put32 (file, 16);
	put16 (file, 3);   // IEEE float
	put16 (file, 2);
	put32 (file, rate);
	put32 (file, rate * 8);
	put16 (file, 8);
	put16 (file, 32);
	std::fwrite ("data", 1, 4, file);
	put32 (file, 0);
	return true;
}

void WavWriter::write (const std::vector<float>& interleaved, size_t frameCount)
{
	if (!file || frameCount == 0)
		return;
	const size_t n = std::min (interleaved.size (), frameCount * 2);
	if (std::fwrite (interleaved.data (), sizeof (float), n, file) != n)
		ok = false;
	dataBytes += n * sizeof (float);
}

bool WavWriter::close ()
{
	if (!file)
		return false;
	const bool fits = dataBytes + 36 <= 0xFFFFFFFFull;
	if (fits)
	{
		std::fseek (file, 4, SEEK_SET);
		put32 (file, static_cast<uint32_t> (dataBytes + 36));
		std::fseek (file, 40, SEEK_SET);
		put32 (file, static_cast<uint32_t> (dataBytes));
	}
	const bool closed = std::fclose (file) == 0;
	file = nullptr;
	return ok && fits && closed;
}

void WavWriter::discard ()
{
	if (file)
	{
		std::fclose (file);
		file = nullptr;
	}
	std::error_code ec;
	if (!name.empty ())
		fs::remove (fs::u8path (name), ec);
}

std::string captureFolder ()
{
	return u8 (fs::u8path (sessionsFolder ()).parent_path () / "capture");
}

bool readCaptureRequest (const std::string& folder, CaptureRequest& out)
{
	std::ifstream in (fs::u8path (folder) / "request.json", std::ios::binary);
	if (!in)
		return false;
	std::stringstream text;
	text << in.rdbuf ();
	json::Value v;
	if (!json::parse (text.str (), v) || !v["id"].isString ())
		return false;
	out.id = v["id"].string;
	out.from = v["from"].num ();
	out.to = v["to"].num ();
	out.file = v["file"].str ();
	out.cancel = v["cancel"].isBool () && v["cancel"].boolean;
	return !out.id.empty ();
}

bool claimCapture (const std::string& folder, const std::string& id)
{
	std::FILE* f = openFile (u8 (fs::u8path (folder) / (id + ".claim")), L"wx", "wx");
	if (!f)
		return false;
	std::fclose (f);
	return true;
}

void writeCaptureStatus (const std::string& folder, const std::string& id, const std::string& json)
{
	std::error_code ec;
	const fs::path dir = fs::u8path (folder);
	fs::create_directories (dir, ec);
	const fs::path next = dir / (id + ".json.next");
	{
		std::ofstream out (next, std::ios::binary | std::ios::trunc);
		out << json;
	}
	fs::rename (next, dir / (id + ".json"), ec);
}

} // namespace suonatore
