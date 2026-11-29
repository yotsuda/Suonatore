// The DAW's tempo against the score's (Lily# docs/daw-link-design.md §7): a plugin tells where the DAW is
// playing and at what tempo and meter; the score says what they should be there. A difference is told with
// the bar it is in, so the user can make the DAW's map the score's (in REAPER, the set-up script does it).

import type { LinkSong } from './lily.ts';
import type { Transport } from './hub.ts';

/** Tempos closer than this are the same (a tempo goes through MIDI's microseconds a quarter: 90 is 90.00009). */
export const BPM_TOLERANCE = 0.05;
/** A tempo change this near counts as here: a block that starts just before one may already have the new tempo. */
export const PLACE_TOLERANCE = 0.05;

function atOrBefore<T extends { Q: number }>(rows: T[], q: number): T | undefined {
    let found: T | undefined;
    for (const r of rows) { if (r.Q <= q + 1e-9) { found = r; } else { break; } }
    return found;
}

/** The bar (1 is the first) that the quarter is in, by the score's meters. */
export function barAt(song: LinkSong, q: number): number {
    let bar = 1, from = 0;
    const meters = song.Meters.length > 0 ? song.Meters : [{ Q: 0, Num: 4, Den: 4 }];
    for (let i = 0; i < meters.length; i++) {
        const m = meters[i], next = meters[i + 1]?.Q ?? Infinity, len = m.Num * 4 / m.Den;
        if (q < next) { return bar + Math.floor((q - Math.max(from, m.Q)) / len + 1e-9); }
        bar += Math.round((next - m.Q) / len);
        from = next;
    }
    return bar;
}

/** What differs at the DAW's place, in words; null when the DAW plays as the score has it (or is stopped). */
export function tempoDifference(song: LinkSong, t: Transport): string | null {
    if (!t.playing || song.Tempo.length === 0 || t.q < 0 || t.q > song.End) { return null; }
    const here = [t.q, t.q + PLACE_TOLERANCE, t.q - PLACE_TOLERANCE].filter(q => q >= 0);
    const bpms = here.map(q => atOrBefore(song.Tempo, q)?.Bpm).filter((b): b is number => b !== undefined);
    const bar = barAt(song, t.q);
    if (bpms.length > 0 && !bpms.some(b => Math.abs(b - t.bpm) <= BPM_TOLERANCE)) {
        return `bar ${bar}: the DAW plays ${round(t.bpm)} bpm, the score says ${round(bpms[0])}`;
    }
    const meters = here.map(q => atOrBefore(song.Meters, q)).filter(m => m !== undefined);
    if (meters.length > 0 && !meters.some(m => m!.Num === t.num && m!.Den === t.den)) {
        return `bar ${bar}: the DAW counts ${t.num}/${t.den}, the score ${meters[0]!.Num}/${meters[0]!.Den}`;
    }
    return null;
}

const round = (n: number) => String(Math.round(n * 100) / 100);

/**
 * The warning in the status bar: shown once a difference is seen twice running, and KEPT — the DAW playing a
 * stretch where the two agree says nothing of the bar that differs (owner's report 2026-11-29: the tempo changed
 * in section B, the warning went while A played, before it could be clicked). It goes when the DAW is set up
 * again (reset), or when the bar it was seen in plays again and agrees there (the DAW's tempo put right by hand).
 */
export class TempoWarning {
    shown: { bar: number; text: string } | null = null;
    private streak = 0;

    check(difference: string | null, bar: number, playing: boolean): void {
        if (difference) {
            this.streak++;
            if (this.streak >= 2) { this.shown = { bar, text: difference }; }
            return;
        }
        this.streak = 0;
        if (this.shown && playing && bar === this.shown.bar) { this.shown = null; }
    }

    reset(): void {
        this.shown = null;
        this.streak = 0;
    }
}
