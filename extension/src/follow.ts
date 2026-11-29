// The DAW's place as the preview follows it (Lily# docs/daw-link-design.md §6): ONE track's word for it.
// Every plugin tells where its track is, and a DAW that computes ahead (Cubase's ASIO-Guard, REAPER's
// anticipative processing) has each track a little ahead or behind the others: taken from them all, the
// place went back and forth and the preview skipped notes (owner's report 2026-11-29, Cubase LE 16). The
// first track to tell leads; another takes over when the leader has said nothing for a while (stopped,
// removed). And a record of what was told, for when it still goes wrong on someone's machine.

import * as fs from 'node:fs';
import * as path from 'node:path';

/** A leader silent this long is replaced by the next track that speaks. */
export const LEADER_SILENT_MS = 300;
/** A track this far (quarters) ahead of where the leader should be by now takes over: the leader lags. A DAW may
 *  process a muted track fitfully (Cubase Pro: the muted melody's place stood still 0.4 s, and the preview fell
 *  behind — owner's report 2026-11-29); the tracks' own spread (computing ahead) stays well under it. */
export const LEADER_LAG_Q = 0.25;
/** …and no farther: a track farther ahead is not where the music is but a jump (a cycle's turn) or a stale word. */
export const LEADER_LAG_MAX_Q = 2;
/** A plugin tells its place at most every 33 ms: words from one track closer than this came queued, stale — a
 *  track joining late sent 16 at once, from before a cycle's turn, and took the lead (owner's report 2026-11-29,
 *  Cubase Pro: the preview leapt to the cycle's end and back). */
export const BURST_MS = 15;

export class Leader<T> {
    private leader: T | undefined;
    private heard = 0;
    private q = 0;
    private qps = 0;
    private readonly last = new Map<T, number>();

    /** Whether this track's word is the one to follow (its place and pace, when known, to see a lagging leader). */
    accept(track: T, now: number, q?: number, qps?: number): boolean {
        const before = this.last.get(track);
        this.last.set(track, now);
        if (before !== undefined && now - before < BURST_MS) { return false; }
        const ahead = q === undefined ? 0 : q - (this.q + (now - this.heard) / 1000 * this.qps);
        const lagging = q !== undefined && this.leader !== track && this.qps > 0 && ahead > LEADER_LAG_Q && ahead < LEADER_LAG_MAX_Q;
        if (this.leader === undefined || this.leader === track || now - this.heard > LEADER_SILENT_MS || lagging) {
            this.leader = track;
            this.heard = now;
            this.q = q ?? 0;
            this.qps = qps ?? 0;
            return true;
        }
        return false;
    }

    /** A track gone: if it led, the next to speak leads. */
    forget(track: T): void {
        if (this.leader === track) { this.leader = undefined; }
        this.last.delete(track);
    }
}

/** The last places told, by every track, written as lines of JSON — `[ms, part, q, bpm, playing, followed, at, lead]` (at: when the
 *  plugin says the DAW was there, the system clock's ms; what the word's way here took is ms - at). */
export class TransportLog {
    private readonly rows: string[] = [];
    private lastWrite = 0;
    private readonly file: string;
    private readonly keep: number;

    constructor(file: string, keep = 4000) {
        this.file = file;
        this.keep = keep;
    }

    add(now: number, part: string, q: number, bpm: number, playing: boolean, followed: boolean, at?: number, lead?: number): void {
        const row: unknown[] = [now, part, Math.round(q * 1e4) / 1e4, Math.round(bpm * 1e3) / 1e3, playing, followed];
        if (at !== undefined) { row.push(Math.round(at)); }
        if (lead !== undefined) { row.push(Math.round(lead)); }
        this.rows.push(JSON.stringify(row));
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
