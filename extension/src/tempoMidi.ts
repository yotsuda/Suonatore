// The score's tempo map as a Standard MIDI File (format 0): its tempos, meters and section markers at their
// quarters — what a DAW with no script reads in as its tempo track (Cubase: File > Import > MIDI File, with
// the tempo track). The same map the REAPER script writes (Lily#'s TempoMapForDaw).

import type { LinkSong } from './lily.ts';

export const TICKS_PER_QUARTER = 480;

function varLen(n: number): number[] {
    const out = [n & 0x7f];
    for (n >>>= 7; n > 0; n >>>= 7) { out.unshift((n & 0x7f) | 0x80); }
    return out;
}

export function tempoMidi(song: LinkSong): Uint8Array {
    type Ev = { tick: number; order: number; bytes: number[] };
    const evs: Ev[] = [];
    const at = (q: number) => Math.max(0, Math.round(q * TICKS_PER_QUARTER));
    for (const m of song.Meters) {
        const pow = Math.max(0, Math.round(Math.log2(m.Den)));
        evs.push({ tick: at(m.Q), order: 0, bytes: [0xff, 0x58, 0x04, m.Num & 0xff, pow, 24, 8] });
    }
    for (const t of song.Tempo) {
        const us = Math.max(1, Math.min(0xffffff, Math.round(60_000_000 / t.Bpm)));
        evs.push({ tick: at(t.Q), order: 1, bytes: [0xff, 0x51, 0x03, (us >> 16) & 0xff, (us >> 8) & 0xff, us & 0xff] });
    }
    for (const m of song.Markers) {
        const text = [...Buffer.from(m.Name, 'utf8')];
        evs.push({ tick: at(m.Q), order: 2, bytes: [0xff, 0x06, ...varLen(text.length), ...text] });
    }
    evs.sort((a, b) => a.tick - b.tick || a.order - b.order);
    const track: number[] = [];
    let last = 0;
    for (const e of evs) { track.push(...varLen(e.tick - last), ...e.bytes); last = e.tick; }
    track.push(...varLen(Math.max(0, at(song.End) - last)), 0xff, 0x2f, 0x00);
    const u32 = (n: number) => [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
    return Uint8Array.from([
        ...Buffer.from('MThd'), ...u32(6), 0, 0, 0, 1, (TICKS_PER_QUARTER >> 8) & 0xff, TICKS_PER_QUARTER & 0xff,
        ...Buffer.from('MTrk'), ...u32(track.length), ...track,
    ]);
}
