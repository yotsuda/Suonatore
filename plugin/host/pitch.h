// The pitch a sound sounds at (owner's request 2026-12-13, through Hanamichi: some of HALion Sonic's basses — Fingered Music
// Man, Precision Roundwound — sound an octave below the key they are given, mapped at a bass's written pitch, and their low
// notes not at all; where a sound is mapped is in its library, which no one may read). The host strikes a sound's keys unheard
// and measures what they sound (`--measure`, measure.cpp); VS Code rounds the difference to octaves (octaves.ts).
//
// YIN (de Cheveigné & Kawahara, 2002): the period is the first lag at which the signal is nearly like itself. It finds the
// period of the waveform, not the loudest partial — a bass whose fundamental is weak is still measured at its fundamental;
// the first lag under the threshold is the shortest period, so a note is not taken an octave low either.
#pragma once

#include <algorithm>
#include <cmath>
#include <cstddef>
#include <vector>

namespace suonatore::host {

/** How like itself a period must be (the cumulative mean normalized difference, 0 alike … 1 not). */
constexpr double PitchThreshold = 0.15;

/** The fundamental of `x` (`n` samples at `rate`) in Hz, between `lowHz` and `highHz`; 0 when no period is clear enough
 *  (a noise, a drum, silence, a sound whose pitch slides). `n` holds at least two periods of `lowHz`. */
inline double fundamental (const float* x, size_t n, double rate, double lowHz = 20, double highHz = 2000)
{
	const size_t tauMax = std::min (n / 2, static_cast<size_t> (rate / lowHz));
	const size_t tauMin = std::max<size_t> (2, static_cast<size_t> (rate / highHz));
	if (tauMax <= tauMin + 2)
		return 0;
	const size_t w = n - tauMax;
	std::vector<double> d (tauMax + 1, 0.0);
	for (size_t tau = 1; tau <= tauMax; ++tau)
	{
		double s = 0;
		for (size_t j = 0; j < w; ++j)
		{
			const double e = static_cast<double> (x[j]) - x[j + tau];
			s += e * e;
		}
		d[tau] = s;
	}
	// (normalized by the mean of the lags before: no dip at lag 0, the threshold one scale for every level)
	d[0] = 1;
	double sum = 0;
	for (size_t tau = 1; tau <= tauMax; ++tau)
	{
		sum += d[tau];
		d[tau] = sum > 0 ? d[tau] * static_cast<double> (tau) / sum : 1;
	}
	size_t tau = tauMin;
	while (tau <= tauMax && d[tau] >= PitchThreshold)
		++tau;
	if (tau > tauMax)
		return 0;
	while (tau + 1 <= tauMax && d[tau + 1] < d[tau])
		++tau;
	// (the dip between samples: a parabola through it and its neighbours)
	double at = static_cast<double> (tau);
	if (tau > 1 && tau < tauMax)
	{
		const double a = d[tau - 1], b = d[tau], c = d[tau + 1];
		const double den = a - 2 * b + c;
		if (den > 0)
			at += 0.5 * (a - c) / den;
	}
	return rate / at;
}

/** A frequency as a MIDI key with its cents (69 = A 440 Hz). */
inline double midiOf (double hz)
{
	return 69 + 12 * std::log2 (hz / 440.0);
}

} // namespace suonatore::host
