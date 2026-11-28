// The plugin the package carries (plugin/Suonatore.vst3), put where a DAW looks for this user's VST3
// plugins — %LOCALAPPDATA%\Programs\Common\VST3 on Windows, ~/Library/Audio/Plug-Ins/VST3 on macOS,
// ~/.vst3 on Linux — when it is not there or is another build. No administrator: it is the user's own
// folder. A DAW that has the plugin loaded holds its file: then the copy waits for the DAW to close.

import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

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

export type InstallResult = { state: 'none' } | { state: 'current'; at: string } | { state: 'installed'; at: string } | { state: 'busy'; at: string; error: string };

/** Puts the carried bundle in the VST3 folder unless the same build is there. */
export function installPlugin(carried: string, folder: string = vst3Folder()): InstallResult {
    if (!fs.existsSync(carried)) { return { state: 'none' }; }
    const at = path.join(folder, path.basename(carried));
    if (fs.existsSync(at) && bundleHash(at) === bundleHash(carried)) { return { state: 'current', at }; }
    try {
        fs.mkdirSync(folder, { recursive: true });
        // The new one beside, then in place: a DAW scanning meanwhile never sees half of it.
        const next = `${at}.new`;
        fs.rmSync(next, { recursive: true, force: true });
        fs.cpSync(carried, next, { recursive: true });
        fs.rmSync(at, { recursive: true, force: true });
        fs.renameSync(next, at);
        return { state: 'installed', at };
    } catch (e) {
        return { state: 'busy', at, error: e instanceof Error ? e.message : String(e) };
    }
}
