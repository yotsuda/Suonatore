// A sound's octave (owner's request 2026-12-13, through Hanamichi): some of HALion Sonic's sounds are mapped an octave off
// the key they are given — its basses Fingered Music Man and Precision Roundwound at a bass's written pitch, an octave above
// what sounds, so a part's B♭1 sounded B♭0 and its G1 nothing. Where a sound is mapped is in its library, which no one may
// read; so the host strikes its keys unheard and measures what they sound (suonatore-host --measure, pitch.h), and the keys
// are moved by the octaves it is off on their way to it — to that sound alone: the score, its PDF and MIDI, the other sounds
// are as they were (owner's decision: "the octave is the sound's; a score must not write +1 for it").
//
// What is known of a sound: the table the extension carries (octaves.json, measured on the owner's PC — tools/measure-octaves.ps1),
// then what was measured on this PC, then what was set by hand (the lens over the part: a measurement can be wrong). A sound
// is known by the library's sound it was made from (stateName.ts `library`), so every copy of it, under any name, is the same
// sound; a sound made from none, by its instrument and its name.

import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { SoundFamily } from './soundFamilies.ts';
import { presetComponent, soundOfState } from './stateName.ts';
import table from '../octaves.json' with { type: 'json' };

/** A key the host struck, what it sounded (a MIDI key with cents; null: no pitch), and its loudest sample. */
export type MeasuredKey = [key: number, sounded: number | null, peak: number];

/** How far off the octave a key may sound and still count (a sound's detune and chorus: a quarter tone and more). */
const OFF_OCTAVE = 0.6;

/** The octaves to move a sound's keys by, from what its keys sounded: the octave they are off by, turned round (a key that
 *  sounds an octave low is moved an octave up: +1). Null — not to be moved by a guess: fewer than two keys sounded a pitch, a
 *  key sounded off an octave's step (a taiko's keys a fourth apart), or they do not agree; one key in error among three that
 *  agree is let be (a pad's ring taken an octave low). */
export function octavesOf(keys: readonly MeasuredKey[]): number | null {
    const offs: number[] = [];
    for (const [key, sounded] of keys) {
        if (sounded === null) { continue; }
        const semitones = sounded - key;
        const octaves = Math.round(semitones / 12);
        if (Math.abs(semitones - 12 * octaves) > OFF_OCTAVE) { return null; }
        offs.push(octaves);
    }
    if (offs.length < 2) { return null; }
    const counts = new Map<number, number>();
    for (const o of offs) { counts.set(o, (counts.get(o) ?? 0) + 1); }
    const [off, agree] = [...counts].sort((a, b) => b[1] - a[1])[0];
    if (agree === offs.length || (agree >= 3 && agree >= offs.length - 1)) { return off === 0 ? 0 : -off; }
    return null;
}

/** The octaves a sound's keys are moved by, in words: "up an octave", "down 2 octaves". */
export function octaveWords(n: number): string {
    const a = Math.abs(n);
    return n === 0 ? 'not moved' : `${n > 0 ? 'up' : 'down'} ${a === 1 ? 'an octave' : `${a} octaves`}`;
}

/** How a sound whose keys would be moved `n` octaves sounds: "an octave low", "2 octaves high". */
export function octaveOff(n: number): string {
    const a = Math.abs(n);
    return `${a === 1 ? 'an octave' : `${a} octaves`} ${n > 0 ? 'low' : 'high'}`;
}

/** …as a lens says it: "+1 octave", "-2 octaves", "0 octaves". */
export function octaveLabel(n: number): string {
    return `${n > 0 ? '+' : n < 0 ? '-' : ''}${Math.abs(n)} octave${Math.abs(n) === 1 ? '' : 's'}`;
}

/** A sound's key in the tables: its library sound (lower case, `/`), else `PLUGIN/NAME` (lower case). */
export function soundKey(plugin: string, name: string, library: string | null): string {
    return (library ?? `${plugin}/${name}`).toLowerCase();
}

/** The key of a saved sound's file. */
export async function soundKeyOfFile(plugin: string, name: string, file: string): Promise<string> {
    let library: string | null = null;
    try { library = soundOfState(presetComponent(await fs.promises.readFile(file))).library; } catch { /* its name */ }
    return soundKey(plugin, name, library);
}

export type OctaveHow = 'table' | 'measured' | 'set';
export interface Octave { octaves: number | null; how: OctaveHow }

/** The octaves a sound's keys are moved by, from what is known of it and its family. Set by hand: as it is set. Measured: a
 *  bass's octave up alone (owner's decision 2026-12-13) — a bass guitar's sound is mapped at its written pitch, an octave above
 *  what sounds, and Lily# writes what sounds; an organ's 16', a synth's sub-oscillator, a sound low by design, are as their
 *  makers made them, and left so (the lens says what was measured; a click there moves them). */
export function octavesMoved(o: Octave | undefined, family: SoundFamily | null | undefined): number {
    if (!o || o.octaves === null) { return 0; }
    if (o.how === 'set') { return o.octaves; }
    return family === 'bass' && o.octaves === 1 ? 1 : 0;
}

const TABLE = table as Record<string, number | null>;

/** What is known of the sounds' octaves: the carried table, then this PC's (measured, set by hand), kept in `file`. */
export class OctaveBook {
    private readonly mine = new Map<string, Octave>();
    private readonly loaded: Promise<void>;
    private readonly file: string;

    constructor(file: string) {
        this.file = file;
        this.loaded = fs.promises.readFile(file, 'utf8').then(text => {
            for (const [k, v] of Object.entries(JSON.parse(text) as Record<string, Octave>)) { this.mine.set(k, v); }
        }).catch(() => undefined);
    }

    /** What is known of the sound; undefined: not yet measured. */
    async get(key: string): Promise<Octave | undefined> {
        await this.loaded;
        const own = this.mine.get(key);
        if (own) { return own; }
        return key in TABLE ? { octaves: TABLE[key], how: 'table' } : undefined;
    }

    /** As it is known now, if it is (for a lens, which cannot wait). */
    now(key: string): Octave | undefined {
        return this.mine.get(key) ?? (key in TABLE ? { octaves: TABLE[key], how: 'table' } : undefined);
    }

    async set(key: string, value: Octave): Promise<void> {
        await this.loaded;
        this.mine.set(key, value);
        await fs.promises.mkdir(path.dirname(this.file), { recursive: true });
        await fs.promises.writeFile(this.file, JSON.stringify(Object.fromEntries(this.mine), null, 1));
    }
}

/** One sound's measurement, as the host says it. */
export interface Measurement { file: string; keys?: MeasuredKey[]; error?: string; ms?: number }

/** The host measuring `files` of an instrument (one process, each sound in turn), each told as it is measured. */
export function measureSounds(hostExe: string, plugin: string, uid: string, files: readonly string[], each: (m: Measurement) => void): Promise<void> {
    return new Promise((resolve, reject) => {
        const p = spawn(hostExe, ['--measure', plugin, uid], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
        let rest = '';
        let failed: string | undefined;
        p.stdout.setEncoding('utf8');
        p.stdout.on('data', (chunk: string) => {
            rest += chunk;
            for (let i = rest.indexOf('\n'); i >= 0; i = rest.indexOf('\n')) {
                const line = rest.slice(0, i).trim();
                rest = rest.slice(i + 1);
                if (!line) { continue; }
                try {
                    const m = JSON.parse(line) as Measurement & { ready?: string };
                    if (m.ready !== undefined) { continue; }
                    if (m.file === undefined) { failed = m.error ?? line; continue; }
                    each(m);
                } catch { /* not a line of its */ }
            }
        });
        p.on('error', reject);
        p.on('close', code => (failed !== undefined || code !== 0 ? reject(new Error(failed ?? `the host ended (${String(code)})`)) : resolve()));
        p.stdin.end(files.map(f => f + '\n').join(''));
    });
}
