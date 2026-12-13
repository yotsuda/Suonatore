// The host (docs/host-design.md): suonatore-host.exe, a small DAW for one .lys — per part, Suonatore playing it into
// a VST3 instrument (or through its own sound font), to the sound card. One JSON command a line on its stdin, one JSON
// event a line on its stdout (§3). Its Suonatore plugins reach the session like a DAW's.

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { LinkHeard, LinkHeardLine, LinkPart, LinkAudio, LinkSong } from './lily.ts';

export interface HostEvent { event: string; [key: string]: unknown }
export interface Instrument { path: string; uid: string; name: string; vendor: string; categories?: string }

/** A drum instrument, as it says itself (VST3's sub-category "Drum"): it sounds a kit's keys alone — Groove Agent SE's
 *  Brush Kit CD from 35 to 57, from -36 dB at 60 to nothing at 72 (measured 2026-12-01: a melody on it was not heard). */
export function isDrumInstrument(i: Instrument): boolean {
    return /(^|\|)Drum(\||$)/i.test(i.categories ?? '');
}

/** An instrument offered at all (owner's decision 2026-12-02). Not Omnivocal, Cubase's vocal synth: it sings in Cubase alone
 *  ("Omnivocal Beta is not available in this DAW" elsewhere — it loads, then refuses). A voice is the singer's in any case
 *  (Lily#'s singer): should it come to sing outside Cubase, it goes there, not among the instruments. Still loaded when the
 *  text names it. */
export function isOffered(name: string): boolean {
    return !/^omnivocal\b/i.test(name.trim());
}

/** The instruments to offer a part (owner's report 2026-12-01): a drum part (Lily# puts the kit on MIDI channel 10, 9
 *  from 0), the drum instruments first, then the rest (a sampler has kits too); any other part, no drum instrument. */
export function instrumentsFor(list: readonly Instrument[], drumPart: boolean): Instrument[] {
    const offered = list.filter(i => isOffered(i.name));
    return drumPart ? [...offered.filter(isDrumInstrument), ...offered.filter(i => !isDrumInstrument(i))] : offered.filter(i => !isDrumInstrument(i));
}

/** The channel Lily# gives a drum part (General MIDI's 10, counted from 0). */
export const DRUM_CHANNEL = 9;

/** A drum part: on the kit's channel, or every note of it a drum's (Lily#'s drum notes — `bd sn hh` — go to channel 10
 *  note by note, whatever the part's own channel). */
export function isDrumPart(part: Pick<LinkPart, 'Channel' | 'Notes'> | undefined): boolean {
    if (!part) { return false; }
    return part.Channel === DRUM_CHANNEL || (part.Notes.length > 0 && part.Notes.every(n => n.Ch === DRUM_CHANNEL));
}

/** Where a .lys keeps its instruments (§2): `<name>.suonatore` beside it. */
export function rigFolder(lys: string): string {
    return path.join(path.dirname(lys), `${path.basename(lys, path.extname(lys))}.suonatore`);
}

/** A track as the host takes it: its name, whether it sounds, its fader (dB) and its place (−1 left … 1 right). */
/** A track of the host: its name, mute and strip; channel — the part's own (0–15): its notes go to the instrument's first
 *  channel, and a note an expression map moved to another channel keeps that one. */
export interface HostTrack { name: string; muted: boolean; volume: number; pan: number; channel: number }

/** The song as the host takes it (owner's request 2026-12-01: it plays by the score's mix, and a part a singer sings
 *  sounds its voice): the tempo map, the meters, the end; the tracks — each part's instrument, as the mix has its line
 *  (`melody`, `chords harmony`: its switch is already the part's Muted), and, for a part some of whose notes a voice
 *  sings, its voice's track `NAME (voice)` (the `voice melody` line: on unless the mix turns it off); and the score's
 *  line over them all (`score`). `heard`: what the preview's mixer hears (Lily#'s request 1, 2026-12-02 — the host has no
 *  mixer of its own: a line switched there, a fader not saved, a mix tried, heard here as there), in place of the score's mix;
 *  the score's line off, every track silent (an audition still heard, engine.h). */
/** The recording's track in Suonatore's own player (no part is named so: Lily#'s names have no parentheses but ` (chords)`). */
export const RECORDING_TRACK = '(recording)';

/** A score played on its recording's bars (Lily#'s request 11, 2026-12-03) as a tempo map: a bar's quarters over its seconds,
 *  from the first bar line on, the first bar's speed back to 0 and the last's on past the end — a straight line between two
 *  bar lines is a tempo held through the bar. `shift`: the recording's second at the map's 0 (the recording's second of a
 *  place is the map's plus it). Undefined: no speed to take (fewer than two bar lines, or a bar of no time). */
export function recordingTiming(bars: readonly { Q: number; T: number }[]): { tempo: { Q: number; Bpm: number }[]; shift: number } | undefined {
    const b = [...bars].filter(x => Number.isFinite(x.Q) && Number.isFinite(x.T)).sort((x, y) => x.Q - y.Q);
    const tempo: { Q: number; Bpm: number }[] = [];
    for (let i = 0; i + 1 < b.length; i++) {
        const dq = b[i + 1].Q - b[i].Q, dt = b[i + 1].T - b[i].T;
        if (dq <= 0) { continue; }
        if (dt <= 0) { return undefined; }
        const bpm = 60 * dq / dt;
        if (tempo.length === 0) { tempo.push({ Q: 0, Bpm: bpm }); }
        if (b[i].Q > 0 && tempo[tempo.length - 1].Bpm !== bpm) { tempo.push({ Q: b[i].Q, Bpm: bpm }); }
    }
    if (tempo.length === 0) { return undefined; }
    return { tempo, shift: b[0].T - b[0].Q * 60 / tempo[0].Bpm };
}

/** The song on its recording's bars: its tempo map theirs (the notes keep their quarters; the host's transport and its
 *  plugins' maps place them in the recording's seconds). As it is without a recording, or one with no speed to take. */
export function onRecording(song: LinkSong, recording: LinkAudio | null | undefined): LinkSong {
    const timing = recording ? recordingTiming(recording.Bars) : undefined;
    return timing ? { ...song, Tempo: timing.tempo, TempoKey: `${song.TempoKey}\nrecording` } : song;
}

export function songMessage(song: LinkSong, heard?: LinkHeard | null, recording?: LinkAudio | null): {
    tempo: [number, number][]; meters: [number, number, number][]; end: number; parts: HostTrack[]; master: { volume: number; pan: number };
} {
    song = onRecording(song, recording);
    const mix = song.Mix;
    const line = (kind: string, track: string | null) => mix.find(l => l.Kind === kind && (track === null || l.Track === track));
    const strip = (l: ReturnType<typeof line>) => ({ volume: l?.Volume ?? 0, pan: l?.Pan ?? 0 });
    const heardLine = (kind: LinkHeardLine['Kind'], name?: string) => heard?.Lines.find(l => l.Kind === kind && l.Name === name);
    const score = heardLine('score');
    const allOff = !!score && (!score.On || score.Volume === null);
    const heardTrack = (l: LinkHeardLine | undefined, fallbackMuted: boolean) =>
        l ? { muted: allOff || !l.On || l.Volume === null, volume: l.Volume ?? 0, pan: l.Pan } : { muted: allOff || fallbackMuted, volume: 0, pan: 0 };
    const parts: HostTrack[] = [];
    for (const p of song.Parts) {
        const chords = p.Name.endsWith(' (chords)');
        const sung = p.Notes.some(n => n.Sung);
        if (heard) {
            parts.push({ name: p.Name, ...heardTrack(heardLine('part', p.Name), p.Muted), channel: p.Channel });
            if (sung) { parts.push({ name: `${p.Name}${VOICE_TRACK}`, ...heardTrack(heardLine('voice', p.Name), false), channel: p.Channel }); }
            continue;
        }
        parts.push({ name: p.Name, muted: p.Muted, ...strip(chords ? line('chords', p.Name) : line('part', p.Name)), channel: p.Channel });
        if (sung) {
            const voice = line('voice', p.Name);
            parts.push({ name: `${p.Name}${VOICE_TRACK}`, muted: voice?.On === false, ...strip(voice), channel: p.Channel });
        }
    }
    // The recording heard with them, as the preview has its line (its WAV given its track by the hub)
    if (recording && recordingTiming(recording.Bars)) {
        parts.push({ name: RECORDING_TRACK, muted: allOff || !recording.On || recording.Volume === null || !recording.File, volume: recording.Volume ?? 0, pan: recording.Pan, channel: 0 });
    }
    return {
        tempo: song.Tempo.map(t => [t.Q, t.Bpm]),
        meters: song.Meters.map(m => [m.Q, m.Num, m.Den]),
        end: song.End,
        parts,
        master: heard ? { volume: score?.Volume ?? 0, pan: score?.Pan ?? 0 } : strip(line('score', null)),
    };
}

/** A voice's track: the part's name and this (hub.ts VOICE_SUFFIX). */
const VOICE_TRACK = ' (voice)';

/** The host's program: the one the package carries, else this repository's build. */
export function hostProgram(extensionPath: string): string | undefined {
    return [path.join(extensionPath, 'plugin', 'suonatore-host.exe'), path.join(extensionPath, '..', 'plugin', 'build', 'bin', 'Release', 'suonatore-host.exe')]
        .find(p => fs.existsSync(p));
}

/** The program run from a copy of its own (in `folder`, named by its size and time): a host running from the package's
 *  file held it, and a new package could not be installed while a window played (2026-12-01). Older copies go when they
 *  can (one still running stays). */
export function shadowCopy(program: string, folder: string): string {
    try {
        const st = fs.statSync(program);
        const name = `suonatore-host-${st.size}-${Math.round(st.mtimeMs)}.exe`;
        const copy = path.join(folder, name);
        fs.mkdirSync(folder, { recursive: true });
        if (!fs.existsSync(copy)) { fs.copyFileSync(program, copy); }
        for (const old of fs.readdirSync(folder)) {
            if (old !== name && /^suonatore-host-.*\.exe$/.test(old)) { try { fs.rmSync(path.join(folder, old)); } catch { /* running */ } }
        }
        return copy;
    } catch {
        return program;
    }
}

/** Cuts what comes into lines (a line may come in pieces, or several at once). */
export class Lines {
    private pending = '';
    push(chunk: string): string[] {
        this.pending += chunk;
        const parts = this.pending.split(/\r?\n/);
        this.pending = parts.pop() ?? '';
        return parts.filter(l => l.length > 0);
    }
}

export class Host {
    private readonly child: ChildProcessWithoutNullStreams;
    private readonly waiting: { event: string; resolve: (e: HostEvent) => void; reject: (e: Error) => void }[] = [];
    private exited = false;
    readonly ready: Promise<HostEvent>;
    /** Every event, as it comes (the errors and the logs among them). */
    onEvent: (e: HostEvent) => void = () => { };
    onExit: (code: number | null) => void = () => { };

    /** `args` after Suonatore's path: `--offline`, a host that renders stems (main.cpp `render`). */
    constructor(program: string, suonatore: string, log: (s: string) => void, args: readonly string[] = []) {
        this.child = spawn(program, [suonatore, ...args], { stdio: 'pipe', windowsHide: true });
        const lines = new Lines();
        this.child.stdout.setEncoding('utf8');
        this.child.stdout.on('data', (chunk: string) => {
            for (const line of lines.push(chunk)) {
                let e: HostEvent;
                try { e = JSON.parse(line) as HostEvent; } catch { log(`host: ${line}`); continue; }
                const i = this.waiting.findIndex(w => w.event === e.event || e.event === 'error');
                if (i >= 0) {
                    const [w] = this.waiting.splice(i, 1);
                    if (e.event === 'error' && w.event !== 'error') { w.reject(new Error(String(e.message))); } else { w.resolve(e); }
                }
                this.onEvent(e);
            }
        });
        this.child.stderr.setEncoding('utf8');
        this.child.stderr.on('data', (s: string) => log(`host (stderr): ${s.trimEnd()}`));
        this.child.on('exit', code => {
            this.exited = true;
            for (const w of this.waiting.splice(0)) { w.reject(new Error(`the host ended (${code})`)); }
            this.onExit(code);
        });
        this.child.on('error', e => {
            this.exited = true;
            for (const w of this.waiting.splice(0)) { w.reject(e); }
        });
        this.ready = this.wait('ready');
    }

    get alive(): boolean { return !this.exited; }

    send(command: Record<string, unknown>): void {
        if (this.exited) { return; }
        this.child.stdin.write(JSON.stringify(command) + '\n');
    }

    /** Sends, and waits for the event that answers it (an error answers too: thrown). */
    ask(command: Record<string, unknown>, event: string, ms = 60000): Promise<HostEvent> {
        const answer = this.wait(event, ms);
        this.send(command);
        return answer;
    }

    /** The next event of this kind, whatever sends it (an error comes instead: thrown). */
    wait(event: string, ms = 60000): Promise<HostEvent> {
        return new Promise((resolve, reject) => {
            const w = { event, resolve, reject };
            this.waiting.push(w);
            setTimeout(() => {
                const i = this.waiting.indexOf(w);
                if (i >= 0) { this.waiting.splice(i, 1); reject(new Error(`the host did not answer (${event})`)); }
            }, ms);
        });
    }

    /** Asked to end (its instruments' states kept), then made to after a few seconds. */
    dispose(): void {
        if (this.exited) { return; }
        this.send({ cmd: 'quit' });
        this.child.stdin.end();
        setTimeout(() => { if (!this.exited) { this.child.kill(); } }, 5000).unref();
    }
}
