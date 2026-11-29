#include "player.h"

#include <algorithm>
#include <cmath>

namespace suonatore {

namespace {
uint8_t byte (const json::Value& v, int lo, int hi, int fallback)
{
	if (!v.isNumber ())
		return static_cast<uint8_t> (fallback);
	return static_cast<uint8_t> (std::clamp (static_cast<int> (std::lround (v.number)), lo, hi));
}
} // namespace

bool snapshotOf (const json::Value& m, std::string message, Snapshot& out)
{
	if (m["type"].str () != "part" || !m["notes"].isArray ())
		return false;
	out = Snapshot {};
	out.version = static_cast<int> (m["version"].num ());
	out.name = m["name"].str ();
	out.channel = byte (m["channel"], 0, 15, 0);
	out.program = m["program"].isNumber () ? byte (m["program"], 0, 127, 0) : -1;
	out.muted = m["muted"].isBool () && m["muted"].boolean;
	out.notes.reserve (m["notes"].array.size ());
	for (auto& n : m["notes"].array)
	{
		// [q, len, key, vel, ch, bend]
		if (!n.isArray () || n.array.size () < 5 || !n.at (0).isNumber () || !n.at (1).isNumber ())
			continue;
		Note note;
		note.q = n.at (0).number;
		note.len = std::max (0.0, n.at (1).number);
		note.key = byte (n.at (2), 0, 127, 60);
		note.vel = byte (n.at (3), 1, 127, 90);
		note.ch = byte (n.at (4), 0, 15, out.channel);
		out.notes.push_back (note);
	}
	std::stable_sort (out.notes.begin (), out.notes.end (), [] (const Note& a, const Note& b) { return a.q < b.q; });
	for (auto& p : m["pedals"].array)
	{
		if (!p.isArray () || !p.at (0).isNumber ())
			continue;
		out.pedals.push_back ({p.at (0).number, p.at (1).isBool () && p.at (1).boolean, static_cast<uint8_t> (out.channel)});
	}
	std::stable_sort (out.pedals.begin (), out.pedals.end (), [] (const Pedal& a, const Pedal& b) { return a.q < b.q; });
	out.message = std::move (message);
	return true;
}

SnapshotSlot::~SnapshotSlot ()
{
	delete current.load ();
	for (auto& [_, s] : retired)
		delete s;
}

void SnapshotSlot::publish (std::unique_ptr<Snapshot> next)
{
	using namespace std::chrono;
	Snapshot* old = current.exchange (next.release (), std::memory_order_acq_rel);
	std::lock_guard<std::mutex> guard (retiredLock);
	auto now = steady_clock::now ();
	// A block lasts milliseconds; five seconds is long past any that began with the old one.
	std::erase_if (retired, [&] (auto& r) {
		if (now - r.first < seconds (5))
			return false;
		delete r.second;
		return true;
	});
	if (old)
		retired.emplace_back (now, old);
}

void Player::silence (std::vector<MidiOut>& out, int offset)
{
	for (size_t i = 0; i < count; ++i)
		emit (out, {offset, MidiOut::Kind::Off, active[i].ch, active[i].key, 0});
	count = 0;
	for (uint8_t ch = 0; ch < 16; ++ch)
		if (pedalDown[ch])
		{
			emit (out, {offset, MidiOut::Kind::Pedal, ch, 64, 0});
			pedalDown[ch] = false;
		}
	emit (out, {offset, MidiOut::Kind::AllOff, 0, 0, 0});
}

int cycleSplit (double qStart, double qps, int samples, bool cycle, double cycleStart, double cycleEnd)
{
	if (!cycle || !(cycleEnd > cycleStart) || !(qps > 0) || samples <= 0 || qStart >= cycleEnd || qStart + qps * samples <= cycleEnd + 1e-9)
		return samples;
	return std::clamp (static_cast<int> (std::ceil ((cycleEnd - qStart) / qps - 1e-9)), 1, samples);
}
void Player::block (const Snapshot* snap, bool playing, double qStart, double qps, int samples, std::vector<MidiOut>& out, int base)
{
	// A block of no samples while it plays is nothing to play, not a stop: what sounds goes on (REAPER hands such
	// blocks as its play starts again; taken for a stop, every note was cut).
	if (playing && samples <= 0 && qps > 0)
		return;
	if (!playing || samples <= 0 || !(qps > 0))
	{
		if (wasPlaying)
			silence (out);
		wasPlaying = false;
		return;
	}
	bool jumped = false;
	double from = qStart;   // the notes begun from here on are played in this block
	const double gap = qStart - lastEnd;
	if (wasPlaying && gap > 0 && gap <= CatchUp && std::abs (gap) > std::max (JumpTolerance, 2 * lastLength))
		// A small step ahead is no seek: what sounds goes on, and the notes begun in the step are played at the block's
		// start. Cubase, just after its cycle turned at a quick tempo, started the next block past where the last ended
		// (0.027 to 0.093): taken for a seek, every note was let go, the cycle's first note cut as it began (owner's
		// report 2026-11-29, melody2).
		from = lastEnd;
	else if (wasPlaying && std::abs (gap) > std::max (JumpTolerance, 2 * lastLength))
	{
		jumped = true;
		silence (out, base); // a loop or a seek: what sounded belongs to another place
		jumpFrom.store (lastEnd, std::memory_order_relaxed);
		jumpTo.store (qStart, std::memory_order_relaxed);
		jumps.fetch_add (1, std::memory_order_release);
	}
	const double qEnd = qStart + qps * samples;
	lastLength = qEnd - qStart;
	auto offsetOf = [&] (double q) {
		return base + std::clamp (static_cast<int> (std::floor ((q - qStart) / qps)), 0, samples - 1);
	};
	const size_t first = out.size ();

	// The sounding notes that end in this block.
	for (size_t i = 0; i < count;)
	{
		if (active[i].end < qEnd)
		{
			emit (out, {offsetOf (active[i].end), MidiOut::Kind::Off, active[i].ch, active[i].key, 0});
			active[i] = active[--count];
		}
		else
			++i;
	}
	if (snap)
	{
		// After a jump, the notes begun up to a block before the place too, at the block's start: a DAW that turns its
		// cycle past the end (Cubase, its cycle's range not told, or told late — owner's report 2026-11-29: the cycle
		// 8 to 16 turned from 16.027 to 8.027) starts the next block past the cycle's start, and the notes on it went
		// unplayed. A seek's place gains at most a note begun a few ms before it.
		if (jumped)
			from = qStart - qps * samples;
		auto it = std::lower_bound (snap->notes.begin (), snap->notes.end (), from, [] (const Note& n, double q) { return n.q < q; });
		for (; it != snap->notes.end () && it->q < qEnd; ++it)
		{
			if (it->q < qStart && it->q + it->len <= qStart)
				continue;   // (begun and over before the block: nothing left of it to play)
			const int at = offsetOf (it->q);
			// The same key already sounding on the channel: off first, then again.
			for (size_t i = 0; i < count; ++i)
				if (active[i].key == it->key && active[i].ch == it->ch)
				{
					emit (out, {at, MidiOut::Kind::Off, it->ch, it->key, 0});
					active[i] = active[--count];
					break;
				}
			emit (out, {at, MidiOut::Kind::On, it->ch, it->key, it->vel});
			const double end = it->q + it->len;
			if (end < qEnd)
				emit (out, {offsetOf (end), MidiOut::Kind::Off, it->ch, it->key, 0});
			else if (count < MaxSounding)
				active[count++] = {end, it->key, it->ch};
		}
		auto p = std::lower_bound (snap->pedals.begin (), snap->pedals.end (), qStart, [] (const Pedal& d, double q) { return d.q < q; });
		for (; p != snap->pedals.end () && p->q < qEnd; ++p)
		{
			emit (out, {offsetOf (p->q), MidiOut::Kind::Pedal, p->ch, 64, static_cast<uint8_t> (p->down ? 127 : 0)});
			pedalDown[p->ch & 15] = p->down;
		}
	}
	// By sample; at one sample, offs before ons (a repeated key), and the pedal after them. An insertion
	// sort: stable, few events, and no memory taken on the audio thread (std::stable_sort may take some).
	auto before = [] (const MidiOut& a, const MidiOut& b) {
		return a.offset != b.offset ? a.offset < b.offset : a.kind < b.kind;
	};
	for (size_t i = first + 1; i < out.size (); ++i)
	{
		MidiOut e = out[i];
		size_t j = i;
		while (j > first && before (e, out[j - 1]))
		{
			out[j] = out[j - 1];
			--j;
		}
		out[j] = e;
	}
	wasPlaying = true;
	lastEnd = qEnd;
}

} // namespace suonatore
