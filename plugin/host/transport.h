// The host's transport (docs/host-design.md): where it plays, in quarter notes, moved on block by block by the
// score's tempo map — what a DAW's transport is to the plugins. No VST3 here: the tests drive it directly.
#pragma once

#include <algorithm>
#include <cmath>
#include <mutex>
#include <vector>

namespace suonatore::host {

struct TempoPoint { double q = 0, bpm = 120; };
struct MeterPoint { double q = 0; int num = 4, den = 4; };

/** What a block is told (the ProcessContext's fields the host fills). */
struct BlockTime
{
	bool playing = false;
	double q = 0, bpm = 120;
	int num = 4, den = 4;
	double bar = 0;   // the bar's start, in quarters
	bool cycle = false;
	double cycleStart = 0, cycleEnd = 0;
	double samples = 0;   // the samples played since the play began (the project's time)
};

class Transport
{
public:
	void setMap (std::vector<TempoPoint> tempo, std::vector<MeterPoint> meters, double end)
	{
		std::lock_guard<std::mutex> g (lock);
		std::sort (tempo.begin (), tempo.end (), [] (auto& a, auto& b) { return a.q < b.q; });
		std::sort (meters.begin (), meters.end (), [] (auto& a, auto& b) { return a.q < b.q; });
		tempos = std::move (tempo);
		meterList = std::move (meters);
		songEnd = end;
	}

	/** The song's end (quarters), and the tempo there (a stem's ring-out after it is timed by it). */
	double end () const
	{
		std::lock_guard<std::mutex> g (lock);
		return songEnd;
	}
	double tempoAt (double q) const
	{
		std::lock_guard<std::mutex> g (lock);
		return bpmAt (q);
	}
	/** Where it is now (quarters). */
	double at () const
	{
		std::lock_guard<std::mutex> g (lock);
		return pos;
	}

	/** From q; to `to` (<= q: on to the end) — `repeat`, round and round from q to `to`; else stopped there. */
	void play (double q, double to, bool repeat)
	{
		std::lock_guard<std::mutex> g (lock);
		pos = std::max (0.0, q);
		setLoop (q, to, repeat);
		playing = true;
		paused = false;
		samples = 0;
	}

	/** Where it stops or turns, its place untouched (the preview's loop button turned while it plays). */
	void loop (double q, double to, bool repeat)
	{
		std::lock_guard<std::mutex> g (lock);
		setLoop (q, to, repeat);
	}

	/** Playing: paused where it is. Paused: on from there. */
	void pause ()
	{
		std::lock_guard<std::mutex> g (lock);
		if (playing) { playing = false; paused = true; }
		else if (paused) { playing = true; paused = false; }
	}

	void stop ()
	{
		std::lock_guard<std::mutex> g (lock);
		playing = false;
		paused = false;
	}

	bool isPlaying () const
	{
		std::lock_guard<std::mutex> g (lock);
		return playing;
	}

	/** The block of `n` samples at `rate`: what it is told, and the place moved past it. */
	BlockTime next (int n, double rate)
	{
		std::lock_guard<std::mutex> g (lock);
		BlockTime t;
		t.playing = playing;
		t.q = pos;
		t.bpm = bpmAt (pos);
		const MeterPoint m = meterAt (pos);
		t.num = m.num;
		t.den = m.den;
		const double barQ = m.num * 4.0 / m.den;
		t.bar = barQ > 0 ? m.q + std::floor ((pos - m.q) / barQ + 1e-9) * barQ : m.q;
		t.cycle = repeatOn;
		t.cycleStart = loopStart;
		t.cycleEnd = loopEnd;
		t.samples = samples;
		if (!playing)
			return t;
		samples += n;
		pos += t.bpm / 60.0 * n / rate;
		if (repeatOn && pos >= loopEnd)
			pos = loopStart + (pos - loopEnd);   // (the plugins split the block across the end themselves: cycleSplit)
		else if (!repeatOn && stopAt > 0 && pos >= stopAt)
			playing = false;   // (this block played to B; the next is stopped)
		else if (!repeatOn && stopAt <= 0 && pos >= songEnd + Tail)
			playing = false;
		return t;
	}

	/** Played on past the song's end this far (quarters) before it stops by itself: the last notes ring out. */
	static constexpr double Tail = 4;

private:
	void setLoop (double q, double to, bool repeat)
	{
		const bool range = to > q;
		repeatOn = range && repeat;
		loopStart = repeatOn ? q : 0;
		loopEnd = repeatOn ? to : 0;
		stopAt = range && !repeat ? to : 0;
	}

	double bpmAt (double q) const
	{
		double bpm = tempos.empty () ? 120 : tempos.front ().bpm;
		for (auto& p : tempos)
		{
			if (p.q > q + 1e-9)
				break;
			bpm = p.bpm;
		}
		return bpm > 0 ? bpm : 120;
	}

	MeterPoint meterAt (double q) const
	{
		MeterPoint m;
		for (auto& p : meterList)
		{
			if (p.q > q + 1e-9)
				break;
			m = p;
		}
		return m;
	}

	mutable std::mutex lock;
	std::vector<TempoPoint> tempos;
	std::vector<MeterPoint> meterList;
	double songEnd = 0;
	double pos = 0, samples = 0;
	bool playing = false, paused = false;
	bool repeatOn = false;
	double loopStart = 0, loopEnd = 0, stopAt = 0;
};

} // namespace suonatore::host
