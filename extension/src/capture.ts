// The DAW's own sound for Lily#'s MP4 (owner's request 2026-11-30): Suonatore Capture, an effect on Cubase's Stereo Out
// (plugin/source/capture.h), is asked by a file to write what is heard from the song's start to its end; Cubase is played
// from bar 1 through our MIDI Remote script, and stopped at the end. A stop or a jump before the end (Stop pressed in Cubase
// or the preview, the ruler or the score clicked) fails it: said in words, and the half-made WAV is gone.

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { LinkSong } from './lily.ts';
import { barsBeats } from './cubaseBridge.ts';

/** The capture folder (beside the sessions' folder: the plugin's captureFolder). */
export function captureFolder(env: NodeJS.ProcessEnv = process.env): string {
    const base = process.platform === 'win32' ? (env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local'))
        : process.platform === 'darwin' ? path.join(os.homedir(), 'Library', 'Application Support') : (env.XDG_DATA_HOME ?? path.join(os.homedir(), '.local', 'share'));
    return path.join(base, 'Suonatore', 'capture');
}

export interface CaptureStatus { state: 'waiting' | 'recording' | 'done' | 'failed'; q: number; why?: string }

/** The bar a quarter is in, as Cubase counts (its Bars+Beats display). */
export const barOf = (song: LinkSong, q: number): number => Number(barsBeats(song, Math.max(0, q)).split('.')[0]);

/** How long after the last note the sound is kept (a reverb, a note let ring): seconds. */
export const TAIL_S = 2;

/** The quarter the capture ends at: the song's end and TAIL_S more at its last tempo. */
export function captureEnd(song: LinkSong): number {
    const bpm = song.Tempo.length > 0 ? song.Tempo[song.Tempo.length - 1].Bpm : 120;
    return song.End + TAIL_S * bpm / 60;
}

/** Words for the user when a capture fails (the plugin's why, and where). */
export function captureFailure(song: LinkSong, status: CaptureStatus, daw = 'Cubase'): string {
    const bar = barOf(song, status.q);
    switch (status.why) {
        case 'stopped': return `${daw} stopped at bar ${bar}, before the end. Export again to record it from the start.`;
        case 'jumped': return `${daw} left its place at bar ${bar} (the score, the ruler or Play was clicked while it was recorded). Export again, and let it play to the end.`;
        case 'notFromStart': return `${daw} did not play from bar 1. Export again.`;
        case 'overrun': return 'the sound came faster than it could be written. Export again.';
        case 'file': return 'the sound could not be written to the disk.';
        case 'closed': return `Suonatore Capture was taken off or ${daw} closed while it was recorded.`;
        case 'cancelled': return 'cancelled.';
        default: return `it failed (${status.why ?? 'unknown'}).`;
    }
}

export interface CaptureDeps {
    /** The DAW, as the words name it ("Cubase", "REAPER"). */
    daw?: string;
    /** Where to put Suonatore Capture, said when it does not answer. */
    whereToPut?: string;
    /** Why the DAW may not have started, said when it does not. */
    notStarted?: string;
    /** Plays the DAW from bar 1 to the end, its loop off. */
    play(): void;
    stop(): void;
    folder?: string;
    pollMs?: number;
    /** How long Suonatore Capture may take to answer the request. */
    answerMs?: number;
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

/** What recordHost needs of the host (host.ts Host). */
export interface Recordable {
    ask(command: Record<string, unknown>, event: string, ms?: number): Promise<{ [key: string]: unknown }>;
    send(command: Record<string, unknown>): void;
}

/** Suonatore's own player records its mix into `wav` (owner's report 2026-12-03: the MP4 had no VST3 sound): the score from
 *  quarter 0 to its end and TAIL_S on, recorded as it plays (main.cpp `record`), asked how it goes a few times a second (the
 *  host writes the WAV as it is asked); rejects with words for the user, as capture does. */
export async function recordHost(host: Recordable, song: LinkSong, wav: string, progress: (text: string, fraction: number) => void,
    cancel: AbortSignal, pollMs = 200): Promise<void> {
    const end = captureEnd(song);
    const lastBar = barOf(song, song.End - 0.001);
    const fail = (status: CaptureStatus) => new Error(status.why === 'file' ? `the sound could not be written to ${wav}.` : captureFailure(song, status, 'Suonatore'));
    let status = await host.ask({ cmd: 'record', file: wav, to: end }, 'record') as unknown as CaptureStatus;
    if (status.state === 'failed') { throw fail(status); }
    for (;;) {
        await sleep(pollMs);
        if (cancel.aborted) {
            host.send({ cmd: 'recordCancel' });
            await host.ask({ cmd: 'recordState' }, 'record').catch(() => undefined);   // (the half-made WAV taken away)
            throw new Error(captureFailure(song, { state: 'failed', q: 0, why: 'cancelled' }, 'Suonatore'));
        }
        status = await host.ask({ cmd: 'recordState' }, 'record') as unknown as CaptureStatus;
        const state: string = status.state;
        if (state === 'done') { return; }
        if (state === 'failed' || state === 'idle') { throw fail(status); }   // (idle: the host lost it — started again)
        if (status.state === 'recording') { progress(`recording, bar ${Math.min(barOf(song, status.q), lastBar)} of ${lastBar}`, Math.min(1, status.q / end)); }
    }
}

function readStatus(file: string): CaptureStatus | undefined {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')) as CaptureStatus; } catch { return undefined; }
}

/** Records the song's whole sound in the DAW (Cubase unless said) into `wav`; progress(text, fraction); rejects with words for the user. */
export async function capture(song: LinkSong, wav: string, deps: CaptureDeps, progress: (text: string, fraction: number) => void,
    cancel: AbortSignal): Promise<void> {
    const folder = deps.folder ?? captureFolder();
    const pollMs = deps.pollMs ?? 200;
    fs.mkdirSync(folder, { recursive: true });
    const id = `c${Date.now()}`;
    const end = captureEnd(song);
    const request = path.join(folder, 'request.json');
    const statusFile = path.join(folder, `${id}.json`);
    const write = (cancelled: boolean) => fs.writeFileSync(request, JSON.stringify({ id, from: 0, to: end, file: wav, ...(cancelled ? { cancel: true } : {}) }), 'utf8');
    write(false);
    const daw = deps.daw ?? 'Cubase';
    const lastBar = barOf(song, song.End - 0.001);   // (the end is the next bar's start)
    let played = false;
    try {
        // Suonatore Capture answers within a few polls of its own (five a second), else it is not there.
        const answerBy = Date.now() + (deps.answerMs ?? 2000);
        let status = readStatus(statusFile);
        while (!status && Date.now() < answerBy && !cancel.aborted) { await sleep(pollMs); status = readStatus(statusFile); }
        if (cancel.aborted) { throw new Error(captureFailure(song, { state: 'failed', q: 0, why: 'cancelled' }, daw)); }
        if (!status) {
            throw new Error(`Suonatore Capture is not on ${daw}'s output: ${deps.whereToPut ?? 'in Cubase\'s MixConsole, put Suonatore Capture (Analyzer) in an insert of Stereo Out'}, then export again.`);
        }
        if (status.state === 'failed') { throw new Error(captureFailure(song, status, daw)); }
        deps.play();
        played = true;
        const startBy = Date.now() + 5000;
        for (;;) {
            await sleep(pollMs);
            if (cancel.aborted) {
                write(true);
                throw new Error(captureFailure(song, { state: 'failed', q: 0, why: 'cancelled' }, daw));
            }
            status = readStatus(statusFile) ?? status;
            if (status.state === 'done') { break; }
            if (status.state === 'failed') { throw new Error(captureFailure(song, status, daw)); }
            if (status.state === 'waiting' && Date.now() > startBy) {
                write(true);
                throw new Error(`${daw} did not start playing. ${deps.notStarted ?? 'Is the Suonatore Bridge in Cubase\'s MIDI Remote, on the port Suonatore?'}`);
            }
            if (status.state === 'recording') {
                progress(`recording ${daw}, bar ${Math.min(barOf(song, status.q), lastBar)} of ${lastBar}`, Math.min(1, status.q / end));
            }
        }
    } finally {
        if (played) { deps.stop(); }
        for (const f of [request, statusFile, path.join(folder, `${id}.claim`)]) { fs.rmSync(f, { force: true }); }
    }
}
