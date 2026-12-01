#include "engine.h"

#include <algorithm>
#include <chrono>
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
			// Suonatore's MIDI to the instrument: the part's own channel to the first (one part to an instrument), a channel an
			// expression map moved a note to kept.
			EventList& from = s->eventsOut ();
			EventList& to = inst->eventsIn ();
			const bool tracing = track->traceLeft > 0 && track->traceEvents.size () < track->traceEvents.capacity ();
			auto traced = [&] (int offset, int kind, int channel, int d1, int d2) {
				if (tracing && track->traceEvents.size () < track->traceEvents.capacity ())
					track->traceEvents.push_back ({track->trace.size (), offset, kind, channel, d1, d2});
			};
			auto channelOf = [&] (int16 ch) { return static_cast<int16> (ch == track->channel ? 0 : ch); };
			for (int32 i = 0; i < from.getEventCount (); ++i)
			{
				Event e {};
				if (from.getEvent (i, e) != kResultOk)
					continue;
				if (e.type == Event::kNoteOnEvent)
				{
					e.noteOn.channel = channelOf (e.noteOn.channel);
					track->sounding[e.noteOn.pitch & 127] = true;
					to.addEvent (e);
					traced (e.sampleOffset, 1, e.noteOn.channel, e.noteOn.pitch, static_cast<int> (std::lround (e.noteOn.velocity * 127)));
				}
				else if (e.type == Event::kNoteOffEvent)
				{
					e.noteOff.channel = channelOf (e.noteOff.channel);
					track->sounding[e.noteOff.pitch & 127] = false;
					to.addEvent (e);
					traced (e.sampleOffset, 0, e.noteOff.channel, e.noteOff.pitch, 0);
				}
				else if (e.type == Event::kLegacyMIDICCOutEvent)
				{
					const int16 ch = channelOf (e.midiCCOut.channel);
					inst->controller (ch, e.midiCCOut.controlNumber, e.midiCCOut.value, e.sampleOffset);
					traced (e.sampleOffset, 2, ch, e.midiCCOut.controlNumber, e.midiCCOut.value);
				}
			}
			// The audition's notes, at their samples (a new plan lets the old one's notes go first), handed over in order.
			std::array<Event, 64> heard {};
			size_t heardCount = 0;
			auto note = [&] (bool on, int key, int offset) {
				if (heardCount == heard.size ())
					return;
				Event& e = heard[heardCount++];
				e = {};
				e.sampleOffset = offset;
				e.type = on ? Event::kNoteOnEvent : Event::kNoteOffEvent;
				if (on) { e.noteOn.channel = 0; e.noteOn.pitch = static_cast<int16> (key); e.noteOn.velocity = 0.75f; e.noteOn.noteId = -1; }
				else { e.noteOff.channel = 0; e.noteOff.pitch = static_cast<int16> (key); e.noteOff.noteId = -1; }
				track->auditionOn[key & 127] = on;
			};
			if (track->auditionNew)
			{
				for (int k = 0; k < 128; ++k)
					if (track->auditionOn[k])
						note (false, k, 0);
				track->auditionNew = false;
				track->auditionPos = 0;
				track->auditionHeard = false;
				track->auditionTries = 0;
				track->auditionBefore = 0;
			}
			// The first notes not heard a moment after they began: the instrument was still reading the sound's samples (HALion,
			// just loaded after a while untouched — owner's report 2026-12-01: the first sound chosen never heard; Groove Agent SE,
			// a kit just loaded — 2026-12-02: now and then its first beat alone was silent, the rest heard, and a plan judged
			// heard as a whole was not played again). Let go, and the plan played again from the top after a moment, until it is
			// heard or the tries run out.
			// Judged on the first notes alone: before the block that would strike the plan's next ones (Lab drive-ga.ps1,
			// 2026-12-02: judged 0.25 s after a drum plan's first beat, the block had struck the hi-hat due exactly then, and a
			// silent first beat was taken as heard — Banger CD, Bourbon).
			double firstOn = 0, judgeAt = 0;   // (in samples: the plan's first notes; the judging)
			if (!track->audition.empty ())
			{
				double first = track->audition.front ().atMs;
				for (auto& a : track->audition)
					first = std::min (first, a.atMs);
				double next = first + Track::AuditionProbeS * 1000.0;
				for (auto& a : track->audition)
					if (a.atMs > first)
						next = std::min (next, a.atMs);
				firstOn = first / 1000.0 * rate;
				judgeAt = next / 1000.0 * rate;
			}
			if (!track->audition.empty () && !track->auditionHeard && track->auditionTries < Track::AuditionTries)
			{
				// (once the first notes are struck — a block after theirs — and the coming block would reach the next)
				if (track->auditionPos > firstOn && track->auditionPos + n > judgeAt)
				{
					for (int k = 0; k < 128; ++k)
						if (track->auditionOn[k])
							note (false, k, 0);
					++track->auditionTries;
					track->auditionPos = -Track::AuditionAgainS * rate;
				}
			}
			const double blockFrom = track->auditionPos;
			if (!track->audition.empty ())
			{
				const double from = track->auditionPos, until = from + n;
				bool left = false;
				for (auto& a : track->audition)
				{
					const double on = a.atMs / 1000.0 * rate, offAt = (a.atMs + a.lenMs) / 1000.0 * rate;
					if (on >= from && on < until)
					{
						note (true, a.key, static_cast<int> (on - from));
						if (track->traceLeft > 0 && track->traceOns.size () < track->traceOns.capacity ())
							track->traceOns.push_back ({track->trace.size (), a.key});
					}
					if (offAt >= from && offAt < until)
						note (false, a.key, static_cast<int> (offAt - from));
					left = left || offAt >= until;
				}
				track->auditionPos = until;
				track->auditionRing = Track::AuditionRingS * rate;
				if (!left)
					track->audition.clear ();
			}
			// (an off before an on at the same sample: a key struck again is let go first)
			std::stable_sort (heard.begin (), heard.begin () + static_cast<std::ptrdiff_t> (heardCount), [] (const Event& a, const Event& b) {
				return a.sampleOffset != b.sampleOffset ? a.sampleOffset < b.sampleOffset : (a.type == Event::kNoteOffEvent && b.type != Event::kNoteOffEvent);
			});
			for (size_t i = 0; i < heardCount; ++i)
				to.addEvent (heard[i]);
			inst->process (t, rate, n);
			sound = inst;
			// Whether the audition is heard: the instrument's own output (the strip's fader aside) rising at its first notes above
			// what sounded just before them — the sound before, ringing out, is no hearing of this one (owner's report 2026-12-02:
			// a Groove Agent SE kit's first beat lost now and then, the kit before still ringing, judged heard).
			if (!track->audition.empty () && !track->auditionHeard)
				if (const float* il = inst->left (); il && inst->right ())
				{
					const float* ir = inst->right ();
					float pk = 0;
					for (int i = 0; i < n; ++i)
						pk = std::max ({pk, std::abs (il[i]), std::abs (ir[i])});
					if (blockFrom + n <= firstOn)
						track->auditionBefore = pk;   // (the last block before the first notes: what rings there)
					else
						track->auditionHeard = pk > std::max (Track::AuditionSilence, Track::AuditionRise * track->auditionBefore);
				}
		}
		const bool ringing = track->auditionRing > 0 && !t.playing;
		track->auditionRing = std::max (0.0, track->auditionRing - n);
		if (track->muted && !ringing)
			continue;
		const float* l = sound->left ();
		const float* r = sound->right ();
		if (!l || !r)
			continue;
		float pk = 0;
		const float gl = track->gainL, gr = track->gainR;
		for (int i = 0; i < n; ++i)
		{
			out[2 * i] += l[i] * gl;
			out[2 * i + 1] += r[i] * gr;
			pk = std::max (pk, std::max (std::abs (l[i] * gl), std::abs (r[i] * gr)));
		}
		if (pk > track->peak.load (std::memory_order_relaxed))
			track->peak.store (pk, std::memory_order_relaxed);
		if (track->traceLeft > 0 && track->trace.size () < track->trace.capacity ())
		{
			track->trace.push_back (pk);
			if (track->traceWall.size () < track->traceWall.capacity ())
				track->traceWall.push_back (std::chrono::duration<double, std::milli> (std::chrono::steady_clock::now ().time_since_epoch ()).count ());
			--track->traceLeft;
		}
	}
	// The score's line over them all.
	const float ml = masterL.load (std::memory_order_relaxed), mr = masterR.load (std::memory_order_relaxed);
	if (ml != 1.f || mr != 1.f)
		for (int i = 0; i < n; ++i)
		{
			out[2 * i] *= ml;
			out[2 * i + 1] *= mr;
		}
	float pk = 0;
	for (int i = 0; i < 2 * n; ++i)
		pk = std::max (pk, std::abs (out[i]));
	if (pk > peak.load (std::memory_order_relaxed))
		peak.store (pk, std::memory_order_relaxed);
}

} // namespace suonatore::host
