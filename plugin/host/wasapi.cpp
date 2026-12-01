#include "wasapi.h"

#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <audioclient.h>
#include <avrt.h>
#include <mmdeviceapi.h>

#include <chrono>
#include <vector>

namespace suonatore::host {

namespace {

template <typename T>
struct Com
{
	T* p = nullptr;
	~Com () { if (p) p->Release (); }
	T** operator& () { return &p; }
	T* operator-> () const { return p; }
	explicit operator bool () const { return p != nullptr; }
};

std::string hr (const char* what, HRESULT h)
{
	char buf[96];
	std::snprintf (buf, sizeof buf, "%s failed (0x%08lx)", what, static_cast<unsigned long> (h));
	return buf;
}

} // namespace

bool Device::start (int block, Render r, std::string& error)
{
	stop ();
	render = std::move (r);
	stopping = false;
	state = 0;
	thread = std::thread ([this, block] { run (block); });
	while (state.load () == 0)
		std::this_thread::sleep_for (std::chrono::milliseconds (5));
	if (state.load () < 0)
	{
		error = failure;
		thread.join ();
		return false;
	}
	return true;
}

void Device::stop ()
{
	stopping = true;
	if (thread.joinable ())
		thread.join ();
}

// Everything on the device's own thread: COM there, the client made there, the blocks rendered there.
void Device::run (int block)
{
	auto fail = [this] (std::string why) { failure = std::move (why); state = -1; };
	if (FAILED (CoInitializeEx (nullptr, COINIT_MULTITHREADED)))
		return fail ("COM could not start on the device's thread");
	struct Uninit { ~Uninit () { CoUninitialize (); } } uninit;

	Com<IMMDeviceEnumerator> devices;
	HRESULT h = CoCreateInstance (__uuidof (MMDeviceEnumerator), nullptr, CLSCTX_ALL, __uuidof (IMMDeviceEnumerator), reinterpret_cast<void**> (&devices));
	if (FAILED (h))
		return fail (hr ("The device list", h));
	Com<IMMDevice> device;
	if (FAILED (h = devices->GetDefaultAudioEndpoint (eRender, eConsole, &device)))
		return fail (hr ("No sound output: the default output", h));
	Com<IAudioClient> client;
	if (FAILED (h = device->Activate (__uuidof (IAudioClient), CLSCTX_ALL, nullptr, reinterpret_cast<void**> (&client))))
		return fail (hr ("The sound output", h));

	// Our own format (stereo 32-bit float) at the device's own rate: Windows converts what it must.
	WAVEFORMATEX* mix = nullptr;
	if (FAILED (h = client->GetMixFormat (&mix)))
		return fail (hr ("The device's format", h));
	const DWORD rate = mix->nSamplesPerSec;
	CoTaskMemFree (mix);
	WAVEFORMATEX format {};
	format.wFormatTag = WAVE_FORMAT_IEEE_FLOAT;
	format.nChannels = 2;
	format.nSamplesPerSec = rate;
	format.wBitsPerSample = 32;
	format.nBlockAlign = 8;
	format.nAvgBytesPerSec = rate * 8;
	const REFERENCE_TIME buffer = 200000;   // 20 ms
	if (FAILED (h = client->Initialize (AUDCLNT_SHAREMODE_SHARED,
	                                    AUDCLNT_STREAMFLAGS_EVENTCALLBACK | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY,
	                                    buffer, 0, &format, nullptr)))
		return fail (hr ("The sound output's set-up", h));
	HANDLE wake = CreateEventW (nullptr, FALSE, FALSE, nullptr);
	struct Close { HANDLE h; ~Close () { CloseHandle (h); } } closeWake {wake};
	client->SetEventHandle (wake);
	UINT32 frames = 0;
	client->GetBufferSize (&frames);
	REFERENCE_TIME streamLatency = 0;
	client->GetStreamLatency (&streamLatency);
	Com<IAudioRenderClient> out;
	if (FAILED (h = client->GetService (__uuidof (IAudioRenderClient), reinterpret_cast<void**> (&out))))
		return fail (hr ("The sound output's buffer", h));

	sampleRate = rate;
	latency = streamLatency / 10000.0 + 1000.0 * frames / rate;
	DWORD task = 0;
	HANDLE mmcss = AvSetMmThreadCharacteristicsW (L"Pro Audio", &task);
	std::vector<float> scratch (static_cast<size_t> (block) * 2);
	// Silence first, so the start does not click; then the blocks as the buffer empties.
	BYTE* data = nullptr;
	if (SUCCEEDED (out->GetBuffer (frames, &data)))
		out->ReleaseBuffer (frames, AUDCLNT_BUFFERFLAGS_SILENT);
	client->Start ();
	state = 1;
	while (!stopping.load ())
	{
		if (WaitForSingleObject (wake, 200) != WAIT_OBJECT_0)
			continue;
		UINT32 padding = 0;
		if (FAILED (client->GetCurrentPadding (&padding)))
			break;
		UINT32 room = frames - padding;
		while (room >= static_cast<UINT32> (block))
		{
			if (FAILED (out->GetBuffer (block, &data)))
				break;
			render (reinterpret_cast<float*> (data), block);
			out->ReleaseBuffer (block, 0);
			room -= block;
		}
	}
	client->Stop ();
	if (mmcss)
		AvRevertMmThreadCharacteristics (mmcss);
}

} // namespace suonatore::host
