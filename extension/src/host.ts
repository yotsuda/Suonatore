// The host (docs/host-design.md): suonatore-host.exe, a small DAW for one .lys — per part, Suonatore playing it into
// a VST3 instrument (or through its own sound font), to the sound card. One JSON command a line on its stdin, one JSON
// event a line on its stdout (§3). Its Suonatore plugins reach the session like a DAW's.

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { LinkSong } from './lily.ts';

export interface HostEvent { event: string; [key: string]: unknown }
export interface Instrument { path: string; uid: string; name: string; vendor: string }

/** Where a .lys keeps its instruments (§2): `<name>.suonatore` beside it. */
export function rigFolder(lys: string): string {
    return path.join(path.dirname(lys), `${path.basename(lys, path.extname(lys))}.suonatore`);
}

/** The song as the host takes it: the tempo map, the meters, the end, the parts and their mutes. */
export function songMessage(song: LinkSong): { tempo: [number, number][]; meters: [number, number, number][]; end: number; parts: { name: string; muted: boolean }[] } {
    return {
        tempo: song.Tempo.map(t => [t.Q, t.Bpm]),
        meters: song.Meters.map(m => [m.Q, m.Num, m.Den]),
        end: song.End,
        parts: song.Parts.map(p => ({ name: p.Name, muted: p.Muted })),
    };
}

/** The host's program: the one the package carries, else this repository's build. */
export function hostProgram(extensionPath: string): string | undefined {
    return [path.join(extensionPath, 'plugin', 'suonatore-host.exe'), path.join(extensionPath, '..', 'plugin', 'build', 'bin', 'Release', 'suonatore-host.exe')]
        .find(p => fs.existsSync(p));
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

    constructor(program: string, suonatore: string, log: (s: string) => void) {
        this.child = spawn(program, [suonatore], { stdio: 'pipe', windowsHide: true });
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

    private wait(event: string, ms = 60000): Promise<HostEvent> {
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
