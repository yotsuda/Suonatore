// A file just written may be held a moment by another program (Windows' virus scan): removing or renaming it then fails
// (EPERM, EBUSY). The tests met it now and then (the plugin "busy" as it was put in place, the session file not renamed),
// and a user's machine may too. Tried again a few times, a little apart, before it is given up.

const HELD = new Set(['EPERM', 'EBUSY', 'EACCES', 'ENOTEMPTY']);

/** Runs `act`, again up to `tries` times `waitMs` apart while it fails as a held file does; else throws as it threw. */
export function retryHeld<T>(act: () => T, tries = 5, waitMs = 30): T {
    for (let i = 1; ; i++) {
        try {
            return act();
        } catch (e) {
            const code = (e as NodeJS.ErrnoException)?.code;
            if (i >= tries || !code || !HELD.has(code)) { throw e; }
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, waitMs);
        }
    }
}
