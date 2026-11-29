// The DAWs Windows says are installed, wherever their installers put them (owner's request 2026-11-29: a DAW is
// not always where its installer offers to put it). Each installer records itself under the Uninstall keys —
// its name (DisplayName), its folder (InstallLocation), its program's icon (DisplayIcon). Read with reg.exe:
// about 50 ms a root and a few ms a key found, off the extension host's thread (a child process). A portable
// REAPER records nothing and is not found here.
//
// The same file is in Lily# (editors/vscode/src/dawRegistry.ts, its plug button for a user without Suonatore)
// and in Suonatore (extension/src/dawRegistry.ts): change both.

import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';

export type RegistryDaw = 'reaper' | 'cubase';
export interface Registered { daw: RegistryDaw; folder: string; icon: string }

export const UNINSTALL_ROOTS = [
    'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
    'HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
    'HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
];

/** reg.exe query's output: each key's values by name. */
export function parseRegQuery(text: string): Map<string, Record<string, string>> {
    const keys = new Map<string, Record<string, string>>();
    let values: Record<string, string> | undefined;
    for (const line of text.split(/\r?\n/)) {
        if (/^HKEY_/.test(line)) {
            values = {};
            keys.set(line.trim(), values);
            continue;
        }
        const m = /^\s+(.+?)\s{4}(REG_[A-Z_]+)\s{4}(.*)$/.exec(line);
        if (m && values) { values[m[1]] = m[3].trim(); }
    }
    return keys;
}

/** The DAW an installer's name says it installed: "REAPER (x64)", "Steinberg Cubase 16", "Cubase LE AI Elements 13". */
export function dawOfDisplayName(name: string): RegistryDaw | null {
    if (/^REAPER\b/i.test(name)) { return 'reaper'; }
    if (/\bCubase\b.*\d/i.test(name)) { return 'cubase'; }
    return null;
}

/** Runs reg.exe with these arguments and gives its output ('' when it fails), in UTF-8 (chcp 65001: a folder
 *  under a user's own name may not be in the console's code page). */
export type RegRun = (args: string[]) => Promise<string>;
export const runReg: RegRun = args => new Promise(resolve => {
    const line = `"chcp 65001>nul & reg.exe ${args.map(a => (a.startsWith('/') ? a : `"${a}"`)).join(' ')}"`;
    execFile('cmd.exe', ['/d', '/s', '/c', line], { windowsHide: true, windowsVerbatimArguments: true, timeout: 5000, maxBuffer: 4 << 20, encoding: 'utf8' },
        (_error, out) => resolve(typeof out === 'string' ? out : ''));
});

/** The DAWs the Uninstall keys name, with their folders and icons. */
export async function registeredDaws(run: RegRun = runReg): Promise<Registered[]> {
    const lists = await Promise.all(UNINSTALL_ROOTS.map(root => run(['query', root, '/s', '/v', 'DisplayName'])));
    const hits: { key: string; daw: RegistryDaw }[] = [];
    for (const out of lists) {
        for (const [key, values] of parseRegQuery(out)) {
            const daw = dawOfDisplayName(values.DisplayName ?? '');
            if (daw) { hits.push({ key, daw }); }
        }
    }
    const details = await Promise.all(hits.map(h => run(['query', h.key])));
    return hits.flatMap((h, i) => {
        const values = parseRegQuery(details[i]).get(h.key) ?? {};
        const folder = (values.InstallLocation ?? '').replace(/^"|"$/g, '');
        const icon = (values.DisplayIcon ?? '').replace(/,\s*-?\d+$/, '').replace(/^"|"$/g, '');
        return folder || icon ? [{ daw: h.daw, folder, icon }] : [];
    });
}

/** The program a registered DAW runs: its icon when that is its program, else the one in its folder
 *  (reaper.exe; Cubase's own, "Cubase 16.exe", found in the folder). */
export async function programOf(r: Registered, list: (dir: string) => Promise<string[]> = dir => fs.promises.readdir(dir).catch(() => [])): Promise<string | null> {
    if (r.daw === 'reaper') {
        if (/(^|[\\/])reaper\.exe$/i.test(r.icon)) { return r.icon; }
        return r.folder ? path.win32.join(r.folder, 'reaper.exe') : null;
    }
    if (/(^|[\\/])Cubase[^\\/]*\.exe$/i.test(r.icon)) { return r.icon; }
    if (!r.folder) { return null; }
    const exe = (await list(r.folder)).find(n => /^Cubase( [A-Za-z]+)* \d+\.exe$/i.test(n));
    return exe ? path.win32.join(r.folder, exe) : null;
}

/** Every registered DAW's program, by DAW (Windows alone; elsewhere none). */
export async function registeredPrograms(platform: string = process.platform, run: RegRun = runReg,
    list?: (dir: string) => Promise<string[]>): Promise<Record<RegistryDaw, string[]>> {
    const out: Record<RegistryDaw, string[]> = { reaper: [], cubase: [] };
    if (platform !== 'win32') { return out; }
    for (const r of await registeredDaws(run)) {
        const program = await programOf(r, list);
        if (program && !out[r.daw].includes(program)) { out[r.daw].push(program); }
    }
    return out;
}
