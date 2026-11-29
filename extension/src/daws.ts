// The DAWs Suonatore can make ready for a score (Lily# docs/daw-link-design.md §8). Each says where it is
// installed and how it is set up; the extension shows ONE button for them all — shown only when one is
// installed, it sets up that one, or asks which when there are several (the last chosen first). A new DAW
// (Cubase: DAWproject) is one more entry in DAWS, with no new button or command.

import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { LinkSong } from './lily.ts';
import { DEFAULT_INSTRUMENT, reaperSetupScript } from './reaper.ts';

export interface SetUpRequest {
    /** The .lys (its path is what the plugins are told). */
    lys: string;
    score: string | null;
    song: LinkSong;
    title: string;
    /** The DAW's settings (suonatore.<id>.*). */
    setting: (key: string) => string;
    /** A folder of the extension's own, for what it writes. */
    storage: string;
}

export interface Daw {
    id: string;
    name: string;
    /** The DAW's program when it is installed: its setting `program`, else where it installs itself. */
    find(setting: (key: string) => string, exists?: (p: string) => boolean, platform?: string, env?: NodeJS.ProcessEnv): string | undefined;
    /** Makes the DAW ready for the score; what it did, for the log. */
    setUp(program: string, request: SetUpRequest): Promise<string>;
    /** Whether a plugin's hello came from this DAW (its name as the DAW gives it, its program). */
    recognizes(host: { name: string; program: string }): boolean;
}

const baseName = (p: string) => p.replace(/\\/g, '/').split('/').pop()!.toLowerCase();

const programFiles = (env: NodeJS.ProcessEnv) => env.ProgramFiles ?? 'C:\\Program Files';

export const REAPER: Daw = {
    id: 'reaper',
    name: 'REAPER',
    find(setting, exists = fs.existsSync, platform = process.platform, env = process.env) {
        const own = setting('program');
        const candidates = own ? [own] : platform === 'win32'
            ? [path.join(programFiles(env), 'REAPER (x64)', 'reaper.exe'), path.join(programFiles(env), 'REAPER', 'reaper.exe')]
            : platform === 'darwin' ? ['/Applications/REAPER.app/Contents/MacOS/REAPER']
                : ['/usr/local/bin/reaper', `${env.HOME ?? ''}/opt/REAPER/reaper`];
        return candidates.find(c => exists(c));
    },
    async setUp(program, r) {
        const script = reaperSetupScript({ path: r.lys, score: r.score, song: r.song, instrument: r.setting('instrument') || DEFAULT_INSTRUMENT, title: r.title });
        const folder = path.join(r.storage, 'reaper');
        await fs.promises.mkdir(folder, { recursive: true });
        const file = path.join(folder, 'set-up.lua');
        await fs.promises.writeFile(file, script, 'utf8');
        // -nonewinst: into the REAPER already open (its project), else a new one.
        spawn(program, ['-nonewinst', file], { detached: true, stdio: 'ignore' }).unref();
        return `REAPER set up for ${r.title}: ${file}`;
    },
    recognizes: host => /^reaper\b/i.test(host.name) || ['reaper.exe', 'reaper'].includes(baseName(host.program)),
};

/** Every DAW Suonatore knows, in the order a choice lists them. */
export const DAWS: readonly Daw[] = [REAPER];

export interface Found { daw: Daw; program: string }

/** The DAWs installed on this machine: where their settings or their own installers put them, else where a
 *  plugin's hello last said it ran (`remembered`, by DAW id — a DAW installed in a place of its own). */
export function findDaws(setting: (daw: Daw, key: string) => string, daws: readonly Daw[] = DAWS, exists: (p: string) => boolean = fs.existsSync,
    remembered: Record<string, string> = {}): Found[] {
    return daws.flatMap(daw => {
        const program = daw.find(key => setting(daw, key), exists) ?? (remembered[daw.id] && exists(remembered[daw.id]) ? remembered[daw.id] : undefined);
        return program ? [{ daw, program }] : [];
    });
}

/** The DAW a plugin's hello came from, and its program, when it is one Suonatore knows and says where it runs. */
export function dawOfHost(host: { name: string; program: string }, daws: readonly Daw[] = DAWS): Found | undefined {
    const daw = daws.find(d => d.recognizes(host));
    return daw && host.program ? { daw, program: host.program } : undefined;
}

/** The found DAWs in the order to offer them: the one chosen last first. */
export function inOffer(found: Found[], last: string | undefined): Found[] {
    return [...found].sort((a, b) => Number(b.daw.id === last) - Number(a.daw.id === last));
}
