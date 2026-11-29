// The score's tempo map as Cubase's own tempo track file (.smt — File > Import > Tempo Track in Cubase Pro; the
// owner exported one, 2026-11-29): MTempoEvent's BPM at PPQ (480 to the quarter), MTimeSignatureEvent's meter at
// its bar. Imported, it replaces the tempo track — where importing a MIDI file's tempo did not take, in a project
// a DAWproject made (owner's report).

import type { LinkSong } from './lily.ts';

export const CUBASE_PPQ = 480;

const f = (n: number) => String(Math.round(n * 1e6) / 1e6);

/** The bar (from 0) each meter starts at, by the meters before it. */
function barsOf(song: LinkSong): { bar: number; q: number; num: number; den: number }[] {
    const meters = song.Meters.length > 0 ? song.Meters : [{ Q: 0, Num: 4, Den: 4 }];
    const out: { bar: number; q: number; num: number; den: number }[] = [];
    let bar = 0, from = 0, len = 4;
    for (const m of meters) {
        bar += Math.round((m.Q - from) / len);
        out.push({ bar, q: m.Q, num: m.Num, den: m.Den });
        from = m.Q;
        len = m.Num * 4 / m.Den;
    }
    return out;
}

export function cubaseTempoTrack(song: LinkSong): string {
    let id = 1000000;
    const next = () => String(++id);
    const tempoRoot = next(), meterRoot = next();
    const tempos = song.Tempo.length > 0 ? song.Tempo : [{ Q: 0, Bpm: 120 }];
    return [
        '<?xml version="1.0" encoding="utf-8"?>',
        '<MasterTrack>',
        '   <rootObjects>',
        `      <root name="Tempo Track" ID="${tempoRoot}"/>`,
        `      <root name="Signature Track" ID="${meterRoot}"/>`,
        '   </rootObjects>',
        '',
        `   <obj class="MTempoTrackEvent" ID="${tempoRoot}">`,
        '      <list name="TempoEvent" type="obj">',
        ...tempos.flatMap(t => [
            `         <obj class="MTempoEvent" ID="${next()}">`,
            `            <float name="BPM" value="${f(t.Bpm)}"/>`,
            `            <float name="PPQ" value="${f(t.Q * CUBASE_PPQ)}"/>`,
            '         </obj>',
        ]),
        '      </list>',
        `      <float name="RehearsalTempo" value="${f(tempos[0].Bpm)}"/>`,
        '   </obj>',
        '',
        `   <obj class="MSignatureTrackEvent" ID="${meterRoot}">`,
        '      <list name="SignatureEvent" type="obj">',
        ...barsOf(song).flatMap(m => [
            `         <obj class="MTimeSignatureEvent" ID="${next()}">`,
            '            <int name="Flags" value="8"/>',
            `            <float name="Start" value="${f(m.q * CUBASE_PPQ)}"/>`,
            '            <float name="Length" value="1"/>',
            `            <int name="Bar" value="${m.bar}"/>`,
            `            <int name="Numerator" value="${m.num}"/>`,
            `            <int name="Denominator" value="${m.den}"/>`,
            '            <int name="TimeSignatureDisplayFlags" value="0"/>',
            `            <int name="Position" value="${Math.round(m.q * CUBASE_PPQ)}"/>`,
            '         </obj>',
        ]),
        '      </list>',
        '   </obj>',
        '',
        '</MasterTrack>',
        '',
    ].join('\n');
}
