// An instrument's saved sounds read from the disk, without the host (owner's request 2026-12-01: the step keys on a
// `sound` waited for the VST to start before the text moved). Where VST3 keeps them — `VST3 Presets\<vendor>\<plugin>\`
// under Documents, AppData and ProgramData, any depth (Heard too) — by the plugin's name, in the order the host lists
// them (presetsOf: the name in lower case, the user's own first where two share one).

import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

export interface SavedSound { name: string; file: string }

/** The folders that hold `VST3 Presets`: Documents (where Windows really keeps it — here OneDrive's), AppData, ProgramData. */
export async function presetRoots(env: NodeJS.ProcessEnv = process.env): Promise<string[]> {
    const documents = await documentsFolder(env);
    return [documents, env.APPDATA ?? '', env.ProgramData ?? env.PROGRAMDATA ?? ''].filter(Boolean).map(d => path.join(d, 'VST3 Presets'));
}

let documents: Promise<string> | undefined;
/** The user's Documents, as Windows has it (moved to OneDrive, it is not ~/Documents): read once from the registry. */
export function documentsFolder(env: NodeJS.ProcessEnv = process.env): Promise<string> {
    const fallback = path.join(os.homedir(), 'Documents');
    if (process.platform !== 'win32') { return Promise.resolve(fallback); }
    documents ??= new Promise(resolve => {
        execFile('reg', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders', '/v', 'Personal'], { windowsHide: true }, (err, out) => {
            const m = /Personal\s+REG_(?:EXPAND_)?SZ\s+(.+)/.exec(String(out ?? ''));
            if (err || !m) { resolve(fallback); return; }
            resolve(m[1].trim().replace(/%([^%]+)%/g, (_, name: string) => env[name] ?? env[name.toUpperCase()] ?? `%${name}%`));
        });
    });
    return documents;
}

/** The .vstpreset files of the plugin named `plugin` (its folder under any vendor's, the name's case aside). */
export async function savedSounds(plugin: string, roots: readonly string[]): Promise<SavedSound[]> {
    const found = new Map<string, SavedSound>();
    const want = plugin.toLowerCase();
    for (const root of roots) {
        const vendors = await fs.promises.readdir(root, { withFileTypes: true }).catch(() => [] as fs.Dirent[]);
        for (const vendor of vendors.filter(v => v.isDirectory())) {
            const inside = await fs.promises.readdir(path.join(root, vendor.name), { withFileTypes: true }).catch(() => [] as fs.Dirent[]);
            for (const folder of inside.filter(d => d.isDirectory() && d.name.toLowerCase() === want)) {
                for (const file of await walk(path.join(root, vendor.name, folder.name))) {
                    const name = path.basename(file, path.extname(file));
                    if (!found.has(name.toLowerCase())) { found.set(name.toLowerCase(), { name, file }); }
                }
            }
        }
    }
    return [...found.values()].sort((a, b) => (a.name.toLowerCase() < b.name.toLowerCase() ? -1 : a.name.toLowerCase() > b.name.toLowerCase() ? 1 : 0));
}

/** The plugins that have a folder of sounds (`VST3 Presets\<vendor>\<plugin>`), by the folder's name, each once (the case of
 *  the first met). */
export async function presetPlugins(roots: readonly string[]): Promise<string[]> {
    const found = new Map<string, string>();
    for (const root of roots) {
        const vendors = await fs.promises.readdir(root, { withFileTypes: true }).catch(() => [] as fs.Dirent[]);
        for (const vendor of vendors.filter(v => v.isDirectory())) {
            const inside = await fs.promises.readdir(path.join(root, vendor.name), { withFileTypes: true }).catch(() => [] as fs.Dirent[]);
            for (const folder of inside.filter(d => d.isDirectory())) {
                if (!found.has(folder.name.toLowerCase())) { found.set(folder.name.toLowerCase(), folder.name); }
            }
        }
    }
    return [...found.values()].sort((a, b) => a.localeCompare(b));
}

async function walk(dir: string): Promise<string[]> {
    const out: string[] = [];
    for (const e of await fs.promises.readdir(dir, { withFileTypes: true }).catch(() => [] as fs.Dirent[])) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) { out.push(...await walk(p)); } else if (/\.vstpreset$/i.test(e.name)) { out.push(p); }
    }
    return out;
}
