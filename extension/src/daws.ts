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
    /** Where its program may be, in order: its setting `program` alone when set, else where it installs itself. */
    candidates(setting: (key: string) => string, platform?: string, env?: NodeJS.ProcessEnv): string[];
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
    candidates(setting, platform = process.platform, env = process.env) {
        const own = setting('program');
        return own ? [own] : platform === 'win32'
            ? [path.join(programFiles(env), 'REAPER (x64)', 'reaper.exe'), path.join(programFiles(env), 'REAPER', 'reaper.exe')]
            : platform === 'darwin' ? ['/Applications/REAPER.app/Contents/MacOS/REAPER']
                : ['/usr/local/bin/reaper', `${env.HOME ?? ''}/opt/REAPER/reaper`];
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

/** Whether a file is there, without waiting on it: a network path that is not there takes a second or more
 *  (measured 1.2 s), and the extension host must not stop for it. */
export const fileThere = (p: string): Promise<boolean> => fs.promises.access(p).then(() => true, () => false);

/** The DAWs installed on this machine: where their settings or their own installers put them, else where a
 *  plugin's hello last said it ran (`remembered`, by DAW id — a DAW installed in a place of its own). Every
 *  place is asked at once; each DAW takes the first of its own that is there. */
export async function findDaws(setting: (daw: Daw, key: string) => string, daws: readonly Daw[] = DAWS, exists: (p: string) => Promise<boolean> = fileThere,
    remembered: Record<string, string> = {}): Promise<Found[]> {
    const lists = daws.map(daw => [...daw.candidates(key => setting(daw, key)), ...(remembered[daw.id] ? [remembered[daw.id]] : [])]);
    const there = await Promise.all(lists.map(list => Promise.all(list.map(exists))));
    return daws.flatMap((daw, i) => {
        const at = there[i].indexOf(true);
        return at >= 0 ? [{ daw, program: lists[i][at] }] : [];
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
