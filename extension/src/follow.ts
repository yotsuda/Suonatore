// The DAW's place as the preview follows it (Lily# docs/daw-link-design.md §6): ONE track's word for it.
// Every plugin tells where its track is, and a DAW that computes ahead (Cubase's ASIO-Guard, REAPER's
// anticipative processing) has each track a little ahead or behind the others: taken from them all, the
// place went back and forth and the preview skipped notes (owner's report 2026-11-29, Cubase LE 16). The
// first track to tell leads; another takes over when the leader has said nothing for a while (stopped,
// removed). And a record of what was told, for when it still goes wrong on someone's machine.

import * as fs from 'node:fs';
import * as path from 'node:path';

/** A leader silent this long is replaced by the next track that speaks. */
export const LEADER_SILENT_MS = 1000;

export class Leader<T> {
    private leader: T | undefined;
    private heard = 0;

    /** Whether this track's word is the one to follow. */
    accept(track: T, now: number): boolean {
        if (this.leader === undefined || this.leader === track || now - this.heard > LEADER_SILENT_MS) {
            this.leader = track;
            this.heard = now;
            return true;
        }
        return false;
    }

    /** A track gone: if it led, the next to speak leads. */
    forget(track: T): void {
        if (this.leader === track) { this.leader = undefined; }
    }
}

/** The last places told, by every track, written as lines of JSON — `[ms, part, q, bpm, playing, followed]`. */
export class TransportLog {
    private readonly rows: string[] = [];
    private lastWrite = 0;
    private readonly file: string;
    private readonly keep: number;

    constructor(file: string, keep = 4000) {
        this.file = file;
        this.keep = keep;
    }

    add(now: number, part: string, q: number, bpm: number, playing: boolean, followed: boolean): void {
        this.rows.push(JSON.stringify([now, part, Math.round(q * 1e4) / 1e4, Math.round(bpm * 1e3) / 1e3, playing, followed]));
        if (this.rows.length > this.keep) { this.rows.splice(0, this.rows.length - this.keep); }
        // Written when the DAW stops, and every few seconds while it plays.
        if (!playing || now - this.lastWrite > 3000) { this.write(now); }
    }

    private write(now: number): void {
        this.lastWrite = now;
        try {
            fs.mkdirSync(path.dirname(this.file), { recursive: true });
            fs.writeFileSync(this.file, this.rows.join('\n') + '\n');
        } catch { /* a log, not the music */ }
    }
}
