// The score's tempo map written into REAPER by itself when the score's tempo changes (owner's decision
// 2026-11-29), on the conditions agreed: the tempo map and the section markers alone (no track is made or
// touched); only into a REAPER whose plugins play this .lys (their hello says so); once the change has rested
// (a tempo being typed, `tempo 4 = 1` on its way to 120, is not written); and not while the DAW plays (it
// waits for the stop). The first song seen of a file is not a change: what REAPER has then is the set-up's.

export interface AutoTempoDeps<S> {
    /** How long a change rests before it is written. */
    restMs: number;
    /** How often a write waiting for the DAW to stop looks again. */
    retryMs: number;
    /** The song's tempo key (the map's fingerprint). */
    keyOf: (song: S) => string;
    /** The REAPER whose plugins play this file now (its program), or none. */
    reaperFor: (path: string) => string | undefined;
    /** Whether the DAW plays this file now. */
    playing: (path: string) => boolean;
    write: (path: string, song: S, program: string) => Promise<void>;
}

export class AutoTempo<S> {
    private readonly known = new Map<string, string>();
    private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
    private readonly deps: AutoTempoDeps<S>;

    constructor(deps: AutoTempoDeps<S>) { this.deps = deps; }

    /** Every song fetched of a file (its tracks are told it): a new tempo map is written, after its rest. */
    seen(path: string, song: S): void {
        const key = this.deps.keyOf(song);
        const before = this.known.get(path);
        if (before === undefined) { this.known.set(path, key); return; }
        if (before === key) { this.cancel(path); return; }
        this.schedule(path, song, this.deps.restMs);
    }

    /** The set-up written by hand (it wrote this map): no write is waiting. */
    written(path: string, song: S): void {
        this.known.set(path, this.deps.keyOf(song));
        this.cancel(path);
    }

    dispose(): void { for (const t of this.timers.values()) { clearTimeout(t); } this.timers.clear(); }

    private cancel(path: string): void {
        const t = this.timers.get(path);
        if (t) { clearTimeout(t); this.timers.delete(path); }
    }

    private schedule(path: string, song: S, ms: number): void {
        this.cancel(path);
        this.timers.set(path, setTimeout(() => { this.timers.delete(path); void this.fire(path, song); }, ms));
    }

    private async fire(path: string, song: S): Promise<void> {
        const program = this.deps.reaperFor(path);
        if (!program) { return; }                               // no REAPER plays it: the warning says so instead
        if (this.deps.playing(path)) { this.schedule(path, song, this.deps.retryMs); return; }
        this.known.set(path, this.deps.keyOf(song));
        await this.deps.write(path, song, program);
    }
}
