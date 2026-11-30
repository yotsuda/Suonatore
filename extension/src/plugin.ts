// The plugin the package carries (plugin/Suonatore.vst3), put where a DAW looks for this user's VST3
// plugins — %LOCALAPPDATA%\Programs\Common\VST3 on Windows, ~/Library/Audio/Plug-Ins/VST3 on macOS,
// ~/.vst3 on Linux — when it is not there or is another build. No administrator: it is the user's own
// folder. A DAW that has the plugin loaded holds its file: then the copy waits for the DAW to close.

import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { retryHeld } from './retry.ts';

export function vst3Folder(platform: string = process.platform, env: NodeJS.ProcessEnv = process.env, home: string = os.homedir()): string {
    if (platform === 'win32') { return path.join(env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'Programs', 'Common', 'VST3'); }
    if (platform === 'darwin') { return path.join(home, 'Library', 'Audio', 'Plug-Ins', 'VST3'); }
    return path.join(home, '.vst3');
}

/** Every file of a folder, by its path inside it. */
function files(dir: string, base = dir): string[] {
    if (!fs.existsSync(dir)) { return []; }
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
        const p = path.join(dir, e.name);
        return e.isDirectory() ? files(p, base) : [path.relative(base, p)];
    }).sort();
}

/** One hash of a bundle: its files' names and bytes. */
export function bundleHash(dir: string): string {
    const h = createHash('sha256');
    for (const f of files(dir)) { h.update(f.replace(/\\/g, '/')); h.update('\0'); h.update(fs.readFileSync(path.join(dir, f))); }
    return h.digest('hex');
}

/** When a bundle was built: its newest file's time (ms). */
export function bundleTime(dir: string): number {
    return Math.max(0, ...files(dir).map(f => fs.statSync(path.join(dir, f)).mtimeMs));
}

export type InstallResult = { state: 'none' } | { state: 'current'; at: string } | { state: 'newer'; at: string } | { state: 'installed'; at: string } | { state: 'busy'; at: string; error: string };

/** Puts the carried bundle in the VST3 folder unless the same build is there — or a newer one: a build put there by
 *  hand (plugin/tools/install.ps1) was replaced by the older one an earlier package carried, at VS Code's next start,
 *  and the DAW played without the fix being tried (2026-11-29). The copy keeps the files' times, which say the build's. */
export function installPlugin(carried: string, folder: string = vst3Folder()): InstallResult {
    if (!fs.existsSync(carried)) { return { state: 'none' }; }
    const at = path.join(folder, path.basename(carried));
    // The new one beside, then in place: a DAW scanning meanwhile never sees half of it. Never left there: a DAW scans
    // Suonatore.vst3.new as a bundle of its own, the same classes, and played that one — an old build, left when the DAW held
    // the plugin and the swap gave up (owner's report 2026-11-30: Cubase ran a build of the morning all day).
    const next = `${at}.new`;
    try { fs.rmSync(next, { recursive: true, force: true }); } catch { /* held by a DAW: taken away at a later start */ }
    if (fs.existsSync(at) && bundleHash(at) === bundleHash(carried)) { return { state: 'current', at }; }
    if (fs.existsSync(at) && bundleTime(at) > bundleTime(carried)) { return { state: 'newer', at }; }
    try {
        fs.mkdirSync(folder, { recursive: true });
        fs.cpSync(carried, next, { recursive: true, preserveTimestamps: true });
        // (a DAW holding the plugin keeps failing: given up after the tries, "busy")
        retryHeld(() => fs.rmSync(at, { recursive: true, force: true }));
        retryHeld(() => fs.renameSync(next, at));
        return { state: 'installed', at };
    } catch (e) {
        try { fs.rmSync(next, { recursive: true, force: true }); } catch { /* held */ }
        return { state: 'busy', at, error: e instanceof Error ? e.message : String(e) };
    }
}
