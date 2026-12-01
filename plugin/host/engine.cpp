#include "engine.h"

#include <algorithm>
#include <cmath>

#include "pluginterfaces/vst/ivstevents.h"

using namespace Steinberg;
using namespace Steinberg::Vst;

namespace suonatore::host {

std::vector<std::unique_ptr<Track>> Engine::swap (std::vector<std::unique_ptr<Track>> next)
{
	std::lock_guard<std::mutex> g (lock);
	std::swap (tracks, next);
	return next;
}

void Engine::render (float* out, int frames)
{
	for (int at = 0; at < frames; at += Block)
		renderBlock (out + 2 * at, std::min (Block, frames - at));
}

void Engine::renderBlock (float* out, int n)
{
	std::fill_n (out, 2 * n, 0.f);
	const BlockTime t = transport.next (n, rate);
	std::unique_lock<std::mutex> g (lock, std::try_to_lock);
	if (!g.owns_lock ())
	{
		skipped.fetch_add (1);
		return;   // (the main thread swapping a track: one block of silence)
	}
	for (auto& track : tracks)
	{
		Plug* s = track->suonatore.get ();
		if (!s)
			continue;
		s->process (t, rate, n);
		Plug* sound = s;
		if (Plug* inst = track->instrument.get ())
		{
			// Suonatore's MIDI to the instrument, every part on its first channel (one part to an instrument).
			EventList& from = s->eventsOut ();
			EventList& to = inst->eventsIn ();
			for (int32 i = 0; i < from.getEventCount (); ++i)
			{
				Event e {};
				if (from.getEvent (i, e) != kResultOk)
					continue;
				if (e.type == Event::kNoteOnEvent)
				{
					e.noteOn.channel = 0;
					track->sounding[e.noteOn.pitch & 127] = true;
					to.addEvent (e);
				}
				else if (e.type == Event::kNoteOffEvent)
				{
					e.noteOff.channel = 0;
					track->sounding[e.noteOff.pitch & 127] = false;
					to.addEvent (e);
				}
				else if (e.type == Event::kLegacyMIDICCOutEvent)
					inst->controller (e.midiCCOut.controlNumber, e.midiCCOut.value, e.sampleOffset);
			}
			// The audition's note: on now, off when its time is up (an earlier one let go first).
			auto off = [&] {
				Event e {};
				e.type = Event::kNoteOffEvent;
				e.noteOff.channel = 0;
				e.noteOff.pitch = static_cast<int16> (track->auditionNote);
				e.noteOff.noteId = -1;
				to.addEvent (e);
				track->auditionNote = -1;
			};
			if (const int key = track->auditionKey.exchange (-1); key >= 0 && key < 128)
			{
				if (track->auditionNote >= 0)
					off ();
				Event e {};
				e.type = Event::kNoteOnEvent;
				e.noteOn.channel = 0;
				e.noteOn.pitch = static_cast<int16> (key);
				e.noteOn.velocity = 0.75f;
				e.noteOn.noteId = -1;
				to.addEvent (e);
				track->auditionNote = key;
				track->auditionLeft = track->auditionMs.load () / 1000.0 * rate;
			}
			else if (track->auditionNote >= 0 && (track->auditionLeft -= n) <= 0)
				off ();
			inst->process (t, rate, n);
			sound = inst;
		}
		if (track->muted)
			continue;
		const float* l = sound->left ();
		const float* r = sound->right ();
		if (!l || !r)
			continue;
		float pk = 0;
		for (int i = 0; i < n; ++i)
		{
			out[2 * i] += l[i];
			out[2 * i + 1] += r[i];
			pk = std::max (pk, std::max (std::abs (l[i]), std::abs (r[i])));
		}
		if (pk > track->peak.load (std::memory_order_relaxed))
			track->peak.store (pk, std::memory_order_relaxed);
	}
	float pk = 0;
	for (int i = 0; i < 2 * n; ++i)
		pk = std::max (pk, std::abs (out[i]));
	if (pk > peak.load (std::memory_order_relaxed))
		peak.store (pk, std::memory_order_relaxed);
}

} // namespace suonatore::host
