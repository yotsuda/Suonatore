// What is heard as a sound is chosen by the step keys (owner's request 2026-12-01: "a bass, low notes; a distorted
// guitar, a power chord; a clean one, a chord — what suits the instrument"), as Lily#'s midiInstrument step sounds the
// sound font (NoteStepper.Values.cs: a guitar's or a bass's open strings — the bass's apart —, a bowed string's, else one
// note in its family's register). A VST3 sound has no General MIDI number of its own: its kind is read from what it says
// (its MediaBay attributes, stateName.ts), else from its name.

import type { SoundAttributes } from './stateName.ts';

export type SoundKind = 'drums' | 'bass' | 'distortedGuitar' | 'guitar' | 'violin' | 'viola' | 'cello' | 'keys' | 'ensemble' | 'high' | 'low' | 'single';

/** [key, at ms, length ms] — the host's audition. */
export type AuditionNote = [number, number, number];

const has = (s: string | null | undefined, re: RegExp) => !!s && re.test(s);

/** The kind of a sound: its General MIDI number when it says one, else its category and character, else its name. */
export function soundKind(name: string, a: SoundAttributes | null, drumInstrument = false): SoundKind {
    const cat = a?.category ?? null, sub = a?.subCategory ?? null, ch = a?.character ?? null, gm = a?.gmProgram ?? null;
    const distorted = has(ch, /(^|\|)(Distorted|Overdriven?)(\||$)/i) || /dist|overdriv|crunch|drive|fuzz|metal|heavy/i.test(name);
    if (drumInstrument || has(cat, /Drum/i) || gm === null && /\b(kit|drums?)\b/i.test(name) && !/bass/i.test(name)) { return 'drums'; }
    if (gm !== null) {
        if ((gm >= 32 && gm <= 39) || gm === 43) { return 'bass'; }
        if (gm === 29 || gm === 30) { return 'distortedGuitar'; }
        if (gm >= 24 && gm <= 31) { return distorted ? 'distortedGuitar' : 'guitar'; }
        if (gm === 40) { return 'violin'; }
        if (gm === 41) { return 'viola'; }
        if (gm === 42) { return 'cello'; }
        if (gm <= 7 || (gm >= 16 && gm <= 23)) { return 'keys'; }   // pianos, organs, accordions
        if ((gm >= 44 && gm <= 55) || (gm >= 88 && gm <= 95) || (gm >= 60 && gm <= 63)) { return 'ensemble'; }   // strings, choirs, pads, brass
        if ((gm >= 8 && gm <= 15) || (gm >= 72 && gm <= 79)) { return 'high'; }   // chromatic percussion, pipes
        if (gm === 58 || gm === 70 || gm === 67) { return 'low'; }   // tuba, bassoon, baritone sax
        return 'single';
    }
    if (has(cat, /^Bass$/i) || has(sub, /Bass/i) || (!cat && /bass/i.test(name))) { return 'bass'; }
    if (has(cat, /Guitar/i) || has(sub, /Guitar/i) || (!cat && /guitar|gtr|strat|tele|nylon/i.test(name))) { return distorted ? 'distortedGuitar' : 'guitar'; }
    if (has(sub, /^Violin$/i) || (!cat && /violin/i.test(name))) { return 'violin'; }
    if (has(sub, /^Viola$/i)) { return 'viola'; }
    if (has(sub, /^(Cello|Violoncello)$/i) || (!cat && /cello/i.test(name))) { return 'cello'; }
    if (has(cat, /^(Piano|Keyboard|Organ|Accordion|Synth Comp)$/i) || (!cat && /piano|keys|organ|rhodes|wurli|clav/i.test(name))) { return 'keys'; }
    if (has(cat, /^(Strings|Synth Pad|Brass|Vocal)$/i) || (!cat && /strings|pad|choir|ensemble|brass/i.test(name))) { return 'ensemble'; }
    if (has(cat, /Chromatic Perc/i)) { return 'high'; }
    return 'single';
}

/** How long after a sound is loaded its audition begins (ms): none — the host itself waits until the instrument answers
 *  (engine.cpp: its first notes struck softly and unheard, the plan played once they sound at once; 2026-12-02). A fixed
 *  wait (300 ms, for HALion Sonic's first note 165–190 ms late, 2026-12-01) was heard by the owner, and too short for a
 *  quarter of Groove Agent SE's kits (Lab drive-lead.ps1) — the time is the PC's and the sound's. */
export const AFTER_LOAD_MS = 0;

/** How hard the host strikes the audition's first notes, unheard, to learn the sound is loaded (engine.h, 2026-12-02): as hard
 *  as they will be played — a soft note answered by a soft layer still left the loud one loading (YAMAHA S90ES Piano played
 *  near silent) — but a drum softly: it rings on through its note's end, and a loud one was heard on top of the first beat. */
export function probeVelocity(kind: SoundKind): number {
    return kind === 'drums' ? 0.15 : 0.75;
}

/** Whether the audition's notes hold (engine.h Track::steady, owner's report 2026-12-03): a sound that falls silent while they
 *  are held was cut by the instrument still reading it, and is played again. Not a drum groove, nor a struck bar (a
 *  glockenspiel, a xylophone): they ring out at once by themselves. */
export function steadyKind(kind: SoundKind): boolean {
    return kind !== 'drums' && kind !== 'high';
}

/** The notes, all `ms` later. */
export function later(notes: AuditionNote[], ms: number): AuditionNote[] {
    return notes.map(([k, at, len]) => [k, at + ms, len]);
}

/** The silence between notes struck apart (ms): enough for a mono synth to strike the next anew. */
export const APART_GAP_MS = 40;

/** The notes a kind is heard in. `fallbackKey`: a single note's, where the kind says no register (the part's own middle). */
export function auditionNotes(kind: SoundKind, fallbackKey = 60): AuditionNote[] {
    // (a strum: string after string, 35 ms apart, ringing on; apart: each string let go a little before the next is struck
    // — Lily#'s bass. Let go exactly as the next came, a mono synth bass took the next as legato and did not strike it
    // again: HALion Sonic's [GM 040] Synth Bass 2 had no attack on its third and fourth notes, and the four were heard
    // unevenly though handed at 0, 320, 640 and 960 ms — owner's report 2026-12-01)
    const strum = (keys: number[], gap: number, len: number): AuditionNote[] => keys.map((k, i) => [k, i * gap, len - i * gap]);
    const apart = (keys: number[], gap: number): AuditionNote[] => keys.map((k, i) => [k, i * gap, gap - APART_GAP_MS]);
    switch (kind) {
        // (owner's requests 2026-12-02 — the kick on the first beat was still lost now and then, a kit's drums loaded one by one:
        // the first beat the toms round, high to the floor, in sixteenths; the second the snare; the third the kick, and the end.
        // An eighth 250 ms. An eighth's rest before the toms made no difference (Lab drive-lead.ps1 -NoRest), and was a wait.)
        case 'drums': return [
            [50, 0, 125], [48, 125, 125], [45, 250, 125], [43, 375, 125],
            [38, 500, 200], [42, 500, 150], [42, 750, 150],
            [36, 1000, 300], [42, 1000, 150],
        ];
        case 'bass': return apart([28, 33, 38, 43], 320);                       // E1 A1 D2 G2, the bass's open strings
        case 'distortedGuitar': return [[40, 0, 1000], [47, 0, 1000], [52, 0, 1000]];   // E5: E2 B2 E3
        case 'guitar': return strum([40, 47, 52, 56, 59, 64], 35, 1600);        // E major, the open chord
        case 'violin': return strum([55, 62, 69, 76], 60, 1300);
        case 'viola': return strum([48, 55, 62, 69], 60, 1300);
        case 'cello': return strum([36, 43, 50, 57], 60, 1300);
        case 'keys': return [[48, 0, 1200], [60, 0, 1200], [64, 0, 1200], [67, 0, 1200]];   // C: C3 and C4 E4 G4
        case 'ensemble': return [[60, 0, 1600], [64, 0, 1600], [67, 0, 1600]];
        case 'high': return [[72, 0, 800]];
        case 'low': return [[43, 0, 800]];
        default: return [[fallbackKey, 0, 800]];
    }
}
