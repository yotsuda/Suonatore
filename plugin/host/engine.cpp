#include "engine.h"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <thread>

#include "pluginterfaces/vst/ivstevents.h"
#include "pluginterfaces/vst/ivstmidicontrollers.h"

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
	// The main thread holds the lock only to move a pointer or two (`with`): waited for a moment rather than the block given up —
	// every track went silent for a block at each swap, and each part handed to its sound as it is ready swaps one more time.
	std::unique_lock<std::mutex> g (lock, std::defer_lock);
	for (int i = 0; i < 200 && !g.try_lock (); ++i)
		std::this_thread::yield ();
	if (!g.owns_lock ())
	{
		skipped.fetch_add (1);
		recordBlock (t, out, n);
		return;   // (held on: one block of silence)
	}
	// Everything let go in every instrument: asked (a stop, a pause, a play from a place), or the score stopped by itself.
	const bool stopped = wasPlaying && !t.playing;
	wasPlaying = t.playing;
	const bool lettingGo = letGo.exchange (false) || stopped;
	for (auto& track : tracks)
	{
		Plug* s = track->suonatore.get ();
		if (!s)
			continue;
		s->process (t, rate, n);
		Plug* sound = s;
		Plug* also = nullptr;     // (heard beside it: Suonatore's own, beside the instrument)
		bool probing = false;   // (the unheard notes struck in this block: its output shut)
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
			auto step = [&] (int what, float peak, float before) {
				if (track->traceLeft > 0 && track->traceSteps.size () < track->traceSteps.capacity ())
					track->traceSteps.push_back ({track->trace.size (), what, peak, before});
			};
			auto channelOf =[&] (int16 ch) { return static_cast<int16> (ch == track->channel ? 0 : ch); };
			// Its notes on let go, on their own channels, before this block's: just handed over (the notes it sounded unheard —
			// their ends in the sound font's), or everything let go. At a stop the pedal up too, and all notes and sounds off
			// for whatever it holds that it was not told by a note (not as it plays on from a place: the new notes at the
			// block's start might be cut — a parameter's change and a note at one sample come in no order).
			if (lettingGo || track->handedOffs)
			{
				track->handedOffs = false;
				for (int k = 0; k < 128; ++k)
					for (int16 ch = 0; ch < 16 && track->sounding[k]; ++ch)
						if (track->sounding[k] & (1u << ch))
						{
							Event e {};
							e.type = Event::kNoteOffEvent;
							e.noteOff.channel = ch;
							e.noteOff.pitch = static_cast<int16> (k);
							e.noteOff.noteId = -1;
							to.addEvent (e);
							track->sounding[k] = static_cast<uint16_t> (track->sounding[k] & ~(1u << ch));
						}
				if (lettingGo)
					for (int ch = 0; ch < 16; ++ch)
						if (track->channelsUsed & (1u << ch))
						{
							inst->controller (ch, kCtrlSustainOnOff, 0, 0);
							track->ccLast[static_cast<size_t> (ch * 128 + kCtrlSustainOnOff)] = -1;
							if (!t.playing)
							{
								inst->controller (ch, kCtrlAllNotesOff, 0, 0);
								inst->controller (ch, kCtrlAllSoundsOff, 0, 0);
							}
						}
			}
			// A sound just given the part: the controllers it was handed before, again (Track::ccLast).
			if (track->ccsAgainS > 0)
			{
				track->ccsAgainS -= n / rate;
				for (int ch = 0; ch < 16; ++ch)
					for (int cc = 0; cc < 128; ++cc)
						if (const int v = track->ccLast[static_cast<size_t> (ch * 128 + cc)]; v >= 0)
							inst->controller (ch, cc, v, 0);
			}
			for (int32 i = 0; i < from.getEventCount (); ++i)
			{
				Event e {};
				if (from.getEvent (i, e) != kResultOk)
					continue;
				if ((e.type == Event::kNoteOnEvent || e.type == Event::kNoteOffEvent) && track->shift != 0)
				{
					int16& pitch = e.type == Event::kNoteOnEvent ? e.noteOn.pitch : e.noteOff.pitch;
					if (pitch + track->shift < 0 || pitch + track->shift > 127)
						continue;
					pitch = static_cast<int16> (pitch + track->shift);
				}
				if (e.type == Event::kNoteOnEvent)
				{
					e.noteOn.channel = channelOf (e.noteOn.channel);
					if (to.addEvent (e) == kResultTrue)
					{
						track->sounding[e.noteOn.pitch & 127] |= static_cast<uint16_t> (1u << (e.noteOn.channel & 15));
						track->channelsUsed |= static_cast<uint16_t> (1u << (e.noteOn.channel & 15));
					}
					traced (e.sampleOffset, 1, e.noteOn.channel, e.noteOn.pitch, static_cast<int> (std::lround (e.noteOn.velocity * 127)));
				}
				else if (e.type == Event::kNoteOffEvent)
				{
					e.noteOff.channel = channelOf (e.noteOff.channel);
					if (to.addEvent (e) == kResultTrue)
						track->sounding[e.noteOff.pitch & 127] = static_cast<uint16_t> (track->sounding[e.noteOff.pitch & 127] & ~(1u << (e.noteOff.channel & 15)));
					traced (e.sampleOffset, 0, e.noteOff.channel, e.noteOff.pitch, 0);
				}
				else if (e.type == Event::kLegacyMIDICCOutEvent)
				{
					const int16 ch = channelOf (e.midiCCOut.channel);
					inst->controller (ch, e.midiCCOut.controlNumber, e.midiCCOut.value, e.sampleOffset);
					if (e.midiCCOut.controlNumber < 128)   // (not a program change: a sound read anew is its own program)
						track->ccLast[static_cast<size_t> ((ch & 15) * 128 + e.midiCCOut.controlNumber)] = e.midiCCOut.value;
					traced (e.sampleOffset, 2, ch, e.midiCCOut.controlNumber, e.midiCCOut.value);
				}
			}
			// The audition's notes, at their samples (a new plan lets the old one's notes go first), handed over in order.
			std::array<Event, 64> heard {};
			size_t heardCount = 0;
			auto note = [&] (bool on, int key, int offset, float velocity = 0.75f) {
				if (heardCount == heard.size ())
					return;
				track->auditionOn[key & 127] = on;
				key += track->shift;
				if (key < 0 || key > 127)
					return;
				Event& e = heard[heardCount++];
				e = {};
				e.sampleOffset = offset;
				e.type = on ? Event::kNoteOnEvent : Event::kNoteOffEvent;
				if (on) { e.noteOn.channel = 0; e.noteOn.pitch = static_cast<int16> (key); e.noteOn.velocity = velocity; e.noteOn.noteId = -1; }
				else { e.noteOff.channel = 0; e.noteOff.pitch = static_cast<int16> (key); e.noteOff.noteId = -1; }
			};
			auto letGo = [&] {
				for (int k = 0; k < 128; ++k)
					if (track->auditionOn[k])
						note (false, k, 0);
			};
			if (track->auditionNew)
			{
				letGo ();
				track->auditionNew = false;
				track->auditionPos = 0;
				track->auditionReady = false;
				track->probeOn = false;
				track->probeWait = 0;
				track->probeSpent = 0;
				track->letGoNext = false;
				track->auditionTries = 0;
				track->auditionCollapses = 0;
				track->quietPeak = track->lastPeak;
				// (the sound before still heard: not judged — its ringing is no measure of the new one, see AuditionQuiet)
				track->auditionHeard = track->quietPeak > Track::AuditionQuiet;
				if (track->auditionHeard)
					step (5, track->quietPeak, 0);
			}
			if (track->letGoNext)
			{
				letGo ();
				track->letGoNext = false;
			}
			// The plan's first notes not heard, before the block that would strike its next ones: listened for again, and the
			// plan played again from its top (see AuditionTries).
			if (!track->audition.empty () && track->auditionReady && !track->auditionHeard && track->auditionTries < Track::AuditionTries)
			{
				double first = track->audition.front ().atMs;
				for (auto& a : track->audition)
					first = std::min (first, a.atMs);
				double next = first + Track::AuditionJudgeS * 1000.0;
				for (auto& a : track->audition)
					if (a.atMs > first)
						next = std::min (next, a.atMs);
				if (track->auditionPos > first / 1000.0 * rate && track->auditionPos + n > next / 1000.0 * rate)
				{
					step (4, track->lastPeak, track->quietPeak);
					letGo ();
					++track->auditionTries;
					track->auditionReady = false;
					track->probeOn = false;
					track->probeWait = Track::ProbeAgainS * rate;
					track->auditionPos = 0;
				}
			}
			const bool playingPlan = !track->audition.empty () && track->auditionReady;
			const double planFrom = track->auditionPos;   // (where in the plan this block starts)
			double firstHeld = 0;                         // (the plan's first notes: until the first of them ends, ms)
			if (playingPlan)
			{
				double first = track->audition.front ().atMs;
				for (auto& a : track->audition)
					first = std::min (first, a.atMs);
				firstHeld = 1e300;
				for (auto& a : track->audition)
					if (a.atMs == first)
						firstHeld = std::min (firstHeld, first + a.lenMs);
			}
			// Not played till the instrument answers (Lab drive-lead.ps1, 2026-12-02): a sound just loaded sounds nothing at
			// first, for as long as it reads its samples — a Groove Agent SE kit 200 to 700 ms on the owner's PC, a different time
			// for each kit and surely for each PC (struck at once, its first beat came 165–245 ms late or not within 250 ms;
			// 300 ms after the load, a quarter of the kits were still silent; 1200 ms, none; HALion's first note 165–190 ms late,
			// 2026-12-01). A fixed wait was too long for most and too short for some: the owner heard the wait, and now and then
			// a first beat lost. So the plan's first notes are struck with the part's output shut (unheard) and the
			// instrument's own output watched: answered at once, it is ready — they are let go, the output opened, and the plan
			// played from its top; else let go and struck again a moment later. Given up after ProbeGiveUpS: played as it is.
			if (!track->audition.empty () && !track->auditionReady)
			{
				if (track->probeOn)
				{
					// (judged below, from this block's output)
				}
				else if (track->probeWait > 0)
					track->probeWait -= n;
				else
				{
					double first = track->audition.front ().atMs;
					for (auto& a : track->audition)
						first = std::min (first, a.atMs);
					for (auto& a : track->audition)
						if (a.atMs == first)
							note (true, a.key, 0, track->probeVelocity);
					track->probeOn = true;
					track->probeAge = 0;
					step (0, track->lastPeak, 0);
				}
			}
			else if (!track->audition.empty ())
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
			// The unheard notes answered: the instrument's own output (the strip's fader aside) rising — the sound before ringing
			// out is no answer (owner's report 2026-12-02: a kit's first beat lost, the kit before still ringing, judged heard).
			float pk = 0;
			if (const float* il = inst->left (); il && inst->right ())
			{
				const float* ir = inst->right ();
				for (int i = 0; i < n; ++i)
					pk = std::max ({pk, std::abs (il[i]), std::abs (ir[i])});
			}
			if (playingPlan && !track->auditionHeard)
				track->auditionHeard = pk > std::max (Track::AuditionSilence, Track::AuditionRise * track->quietPeak);
			// Its first notes cut by the instrument as they are held (see Track::steady): let go, and played again from the unheard notes.
			if (playingPlan && track->steady)
			{
				if (planFrom == 0)
					track->planMax = 0;
				track->planMax = std::max (track->planMax, pk);
				const double atMs = planFrom / rate * 1000.0;
				if (track->auditionCollapses < Track::AuditionCollapses && atMs < std::min (firstHeld, Track::CollapseS * 1000.0)
				    && track->planMax > 10 * Track::AuditionSilence && pk < track->planMax / Track::CollapseDrop)
				{
					step (6, pk, track->planMax);
					++track->auditionCollapses;
					track->letGoNext = true;   // (its notes let go in the next block, before the unheard ones are struck again)
					track->auditionReady = false;   // (heard it was: not judged again — the sound before's ringing is no measure)
					track->probeOn = false;
					track->probeWait = 0;
					track->auditionPos = 0;
				}
			}
			probing = !track->audition.empty () && !track->auditionReady;
			if (probing)
			{
				track->probeSpent += n;
				// (rising over the block before; or over what rang before the notes were first struck — an earlier strike ringing
				// on, a pad's long release, sounds all the same: Xtraction answered only on its 13th strike, 2026-12-02)
				if (track->probeOn && pk > std::max (Track::AuditionSilence, Track::AuditionRise * std::min (track->lastPeak, track->quietPeak)))
				{
					track->auditionReady = true;   // (the unheard notes let go, and the plan's first struck, in the next block)
					track->auditionPos = 0;
					track->letGoNext = true;
					step (1, pk, track->lastPeak);
				}
				else if (track->probeOn && (track->probeAge += n) >= Track::ProbeAnswerS * rate)
				{
					step (2, pk, track->lastPeak);
					track->probeOn = false;
					track->probeWait = Track::ProbeAgainS * rate;
					track->letGoNext = true;
				}
				if (!track->auditionReady && track->probeSpent >= Track::ProbeGiveUpS * rate)
				{
					track->auditionReady = true;
					track->auditionHeard = true;   // (given up: played as it is, not judged again)
					step (3, pk, track->lastPeak);
					track->auditionPos = 0;
					track->letGoNext = true;
				}
			}
			track->lastPeak = pk;
			// Handed over as it answers (Track::handing): till then the part heard from Suonatore's sound font.
			if (track->handing)
			{
				float own = 0;   // (the sound font's: the part sounding)
				if (const float* sl = s->left (); sl && s->right ())
				{
					const float* sr = s->right ();
					for (int i = 0; i < n; ++i)
						own = std::max ({own, std::abs (sl[i]), std::abs (sr[i])});
				}
				if (own > Track::AuditionSilence)
					track->handSpent += n;
				if (!t.playing || pk > Track::AuditionSilence || track->handSpent >= Track::HandGiveUpS * rate)
				{
					track->handing = false;
					track->handedOffs = true;
					s->performEdit (SuonatoreSoundParam, 0.0);   // (drained from its next block)
				}
				else
					sound = s;
			}
			if (sound == inst)
				also = s;   // (silent, or a handed part's last notes ringing out)
		}
		const bool ringing = track->auditionRing > 0 && !t.playing;
		track->auditionRing = std::max (0.0, track->auditionRing - n);
		if (track->stem)
		{
			auto& c = track->stemChunk;
			c.assign (2 * static_cast<size_t> (n), 0.f);
			const float* l = sound->left ();
			const float* r = sound->right ();
			const float* al = also ? also->left () : nullptr;
			const float* ar = also ? also->right () : nullptr;
			if (l && r && !probing)
				for (int i = 0; i < n; ++i)
				{
					c[2 * static_cast<size_t> (i)] = l[i] + (al && ar ? al[i] : 0.f);
					c[2 * static_cast<size_t> (i) + 1] = r[i] + (al && ar ? ar[i] : 0.f);
				}
			track->stem->write (c, static_cast<size_t> (n));
		}
		// (shut while the unheard notes are struck: they are not to be heard)
		if ((track->muted && !ringing) || probing)
			continue;
		const float* l = sound->left ();
		const float* r = sound->right ();
		if (!l || !r)
			continue;
		float pk = 0;
		const float gl = track->gainL, gr = track->gainR;
		const float* al = also ? also->left () : nullptr;
		const float* ar = also ? also->right () : nullptr;
		const bool both = al && ar;
		for (int i = 0; i < n; ++i)
		{
			const float sl = (l[i] + (both ? al[i] : 0.f)) * gl, sr = (r[i] + (both ? ar[i] : 0.f)) * gr;
			out[2 * i] += sl;
			out[2 * i + 1] += sr;
			pk = std::max (pk, std::max (std::abs (sl), std::abs (sr)));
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
	// Under full scale (LimitAt): the gain a sample needs, at once; back up toward 1 by LimitReleaseS.
	const float release = static_cast<float> (1.0 - std::exp (-1.0 / (LimitReleaseS * rate)));
	for (int i = 0; i < n; ++i)
	{
		const float x = std::max (std::abs (out[2 * i]), std::abs (out[2 * i + 1]));
		limitGain += (1.f - limitGain) * release;
		if (x * limitGain > LimitAt)
			limitGain = LimitAt / x;
		out[2 * i] *= limitGain;
		out[2 * i + 1] *= limitGain;
	}
	float pk = 0;
	for (int i = 0; i < 2 * n; ++i)
		pk = std::max (pk, std::abs (out[i]));
	if (pk > peak.load (std::memory_order_relaxed))
		peak.store (pk, std::memory_order_relaxed);
	recordBlock (t, out, n);
}

void Engine::recordBlock (const BlockTime& t, const float* out, int n)
{
	const auto s = recorder.state ();
	if (s != suonatore::Recorder::State::Waiting && s != suonatore::Recorder::State::Recording)
		return;
	std::array<float, Block> l, r;
	for (int i = 0; i < n; ++i)
	{
		l[i] = out[2 * i];
		r[i] = out[2 * i + 1];
	}
	recorder.block (t.playing, t.q, t.bpm / 60.0 / rate, l.data (), r.data (), n);
}

} // namespace suonatore::host
