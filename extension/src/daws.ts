// The DAWs Suonatore can make ready for a score (Lily# docs/daw-link-design.md §8). Each says where it is
// installed and how it is set up; the extension shows ONE button for them all — shown only when one is
// installed, it sets up that one, or asks which when there are several (the last chosen first). A new DAW
// (Cubase: DAWproject) is one more entry in DAWS, with no new button or command.

import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { LinkSong } from './lily.ts';
import { VOICE_SUFFIX } from './hub.ts';
import { cubaseTempoTrack } from './cubaseTempo.ts';
import { dawProject } from './dawproject.ts';
import { DEFAULT_INSTRUMENT, reaperSetupScript } from './reaper.ts';
import { tempoMidi } from './tempoMidi.ts';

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
    /** Shows the user what to do by hand (Markdown), where a DAW cannot be set up from outside. */
    guide: (markdown: string) => Promise<void>;
    /** The tracks of this file whose plugins are connected now (their part names): the tracks are made. */
    connected: string[];
    /** The tempo map to bring in again (the DAW tempo warning), not the whole set-up (the plug button). */
    tempoAgain?: boolean;
    /** The tempo map alone (the score's tempo changed; autoTempo.ts): no track made or touched. */
    tempoOnly?: boolean;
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

/** A script's file name: its own each time for one that goes on running (runInReaper). */
export function reaperScriptName(name: string, script: string, now: number): string {
    return /reaper\.defer\(/.test(script) ? `${name.replace(/\.lua$/i, '')}-${now}.lua` : name;
}
/** A file of an earlier run of that script, a minute old: to go. */
export function reaperScriptStale(name: string, file: string, now: number): boolean {
    const m = /^(.*)-(\d+)\.lua$/i.exec(file);
    return !!m && m[1] === name.replace(/\.lua$/i, '') && now - Number(m[2]) > 60_000;
}

/** Runs a script in the REAPER already open (-nonewinst; else a new one), written to the extension's storage. A script that
 *  goes on running (a watcher: reaper.defer) is written under a name of its own each time (name-<ms>.lua, the older ones
 *  of that name gone after a minute): REAPER, told to run a script still running, ends it rather than run it again — Play
 *  pressed while A-B played went neither back to A nor stopped at B (owner's report 2026-11-29). */
export async function runInReaper(program: string, storage: string, name: string, script: string): Promise<string> {
    const folder = path.join(storage, 'reaper');
    await fs.promises.mkdir(folder, { recursive: true });
    const now = Date.now();
    const file = path.join(folder, reaperScriptName(name, script, now));
    for (const old of await fs.promises.readdir(folder).catch(() => [] as string[])) {
        if (reaperScriptStale(name, old, now)) { await fs.promises.rm(path.join(folder, old), { force: true }).catch(() => undefined); }
    }
    await fs.promises.writeFile(file, script, 'utf8');
    spawn(program, ['-nonewinst', file], { detached: true, stdio: 'ignore' }).unref();
    return file;
}

/** The preview's Play in REAPER (owner's requests 2026-11-29; Lily#'s setDawPlayer): from the quarter q (the project's tempo
 *  map is the score's: set up by Suonatore) — playing, the play moved there (a seek: the plugins take it as a jump), else
 *  played from there; not stopped and played again (pressed while it played, the stop and the play came at once and
 *  REAPER's computing ahead mixed the two places). To `to` (null: on to the end): `repeat`, REAPER loops q to `to`; else
 *  its repeat off, and a watcher in REAPER stops it at `to` (REAPER cannot be told to stop at a place: the A-B flags alone
 *  play the bars once, as the preview does). Each Play and Stop marks REAPER (the ExtState Suonatore/play): a watcher of
 *  an older one lets go. */
export function reaperPlayScript(q: number, to: number | null = null, repeat = false): string {
    const until = to !== null && to > q ? to : null;
    return [
        '-- Suonatore: the Lily# preview\'s Play, from its A flag\'s bar',
        ...reaperMark(q),
        ...reaperLoop(until, repeat),
        'if reaper.GetPlayState() & 1 == 1 then',
        '  reaper.SetEditCurPos(at, true, true)',
        'else',
        '  reaper.SetEditCurPos(at, true, false)',
        '  reaper.OnPlayButton()',
        'end',
        ...reaperWatch(until, repeat),
        '',
    ].join('\n');
}

/** The preview's loop button turned while REAPER plays (owner's report 2026-11-29: turned off while it looped A-B, it went
 *  on looping): where it now stops or turns, its place untouched. */
export function reaperLoopScript(q: number, to: number | null, repeat: boolean): string {
    const until = to !== null && to > q ? to : null;
    return ['-- Suonatore: the Lily# preview\'s loop button', ...reaperMark(q), ...reaperLoop(until, repeat), ...reaperWatch(until, repeat), ''].join('\n');
}

const qn = (x: number) => Math.max(0, Math.round(x * 1e6) / 1e6);
/** This script's mark (an older watcher lets go), and `at`: the quarter q's time. */
function reaperMark(q: number): string[] {
    return ['local id = tostring(reaper.time_precise())', 'reaper.SetExtState("Suonatore", "play", id, false)', `local at = reaper.TimeMap2_QNToTime(0, ${qn(q)})`];
}
/** Repeat: the loop at to `until`, the repeat on; else the repeat off. */
function reaperLoop(until: number | null, repeat: boolean): string[] {
    return until !== null && repeat
        ? [`reaper.GetSet_LoopTimeRange(true, true, at, reaper.TimeMap2_QNToTime(0, ${qn(until)}), false)`, 'reaper.GetSetRepeat(1)']
        : ['reaper.GetSetRepeat(0)'];
}
/** Not repeating, a place to stop: a watcher stopping REAPER there (letting go when another script marks REAPER, REAPER
 *  stops, or the play is moved away). */
function reaperWatch(until: number | null, repeat: boolean): string[] {
    return until !== null && !repeat ? [
        `local stopAt = reaper.TimeMap2_QNToTime(0, ${qn(until)})`,
        'local waits = 0',
        'local function watch()',
        '  if reaper.GetExtState("Suonatore", "play") ~= id then return end',
        '  waits = waits + 1',
        // (paused, it waits: on again from the pause, it still stops at B — the preview's Pause)
        '  local state = reaper.GetPlayState()',
        '  if waits > 6 and state == 0 then return end',
        '  if waits > 6 and state & 1 == 1 then',
        '    local pos = reaper.GetPlayPosition()',
        // (50 ms early: a look comes every ~33 ms, and the next bar's first note sounded a little — owner's report 2026-11-29;
        // a guess at the next look did no better, and was let go)
        '    if pos >= stopAt - 0.05 and pos < stopAt + 0.5 then reaper.OnStopButton() return end',
        '    if pos >= stopAt + 0.5 or pos < at - 0.5 then return end',
        '  end',
        '  reaper.defer(watch)',
        'end',
        'reaper.defer(watch)',
    ] : [];
}
/** The preview's Pause: REAPER paused there, or on again from there (its watcher, if any, waits through the pause). */
export function reaperPauseScript(): string {
    return ['-- Suonatore: the Lily# preview\'s Pause', 'reaper.OnPauseButton()', ''].join('\n');
}

/** …and its Stop (an older Play's watcher lets go). */
export function reaperStopScript(): string {
    return ['-- Suonatore: the Lily# preview\'s Stop', 'reaper.SetExtState("Suonatore", "play", tostring(reaper.time_precise()), false)', 'reaper.OnStopButton()', ''].join('\n');
}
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
        const script = reaperSetupScript({ path: r.lys, score: r.score, song: r.song, instrument: r.setting('instrument') || DEFAULT_INSTRUMENT, title: r.title, tempoOnly: r.tempoOnly });
        const folder = path.join(r.storage, 'reaper');
        await fs.promises.mkdir(folder, { recursive: true });
        const file = path.join(folder, r.tempoOnly ? 'tempo.lua' : 'set-up.lua');
        await fs.promises.writeFile(file, script, 'utf8');
        // -nonewinst: into the REAPER already open (its project), else a new one.
        spawn(program, ['-nonewinst', file], { detached: true, stdio: 'ignore' }).unref();
        return r.tempoOnly ? `REAPER: the tempo map of ${r.title} written again: ${file}` : `REAPER set up for ${r.title}: ${file}`;
    },
    recognizes: host => /^reaper\b/i.test(host.name) || ['reaper.exe', 'reaper'].includes(baseName(host.program)),
};

/** Cubase's programs where Steinberg installs them, the newest first (`Cubase 16\Cubase 16.exe`, …). */
function cubasePrograms(platform: string, env: NodeJS.ProcessEnv, list: (dir: string) => string[]): string[] {
    const byVersion = (names: string[]) => names.filter(n => /^Cubase \d+/i.test(n)).sort((a, b) => parseInt(b.replace(/\D+/g, ' ').trim()) - parseInt(a.replace(/\D+/g, ' ').trim()));
    if (platform === 'win32') {
        const root = path.join(programFiles(env), 'Steinberg');
        return byVersion(list(root)).map(n => path.join(root, n, `${n}.exe`));
    }
    if (platform === 'darwin') { return byVersion(list('/Applications').map(n => n.replace(/\.app$/i, ''))).map(n => `/Applications/${n}.app/Contents/MacOS/${n}`); }
    return [];
}
const listDir = (dir: string) => { try { return fs.readdirSync(dir); } catch { return []; } };

/**
 * Cubase: nothing sets it up from outside — no script, and DAWproject (Pro and Artist alone, from 14.0.20)
 * is not in LE or Elements. So the score's tempo map goes into a MIDI file to import, and the user is shown
 * the tracks to make (an instrument track with Suonatore, named after each part; the voices' tracks) and which
 * to mute (Lily# docs/daw-link-design.md §8; owner 2026-11-29, Cubase LE 16).
 */
export const CUBASE: Daw = {
    id: 'cubase',
    name: 'Cubase',
    candidates(setting, platform = process.platform, env = process.env) {
        const own = setting('program');
        return own ? [own] : cubasePrograms(platform, env, listDir);
    },
    async setUp(_program, r) {
        const folder = path.join(r.storage, 'cubase');
        await fs.promises.mkdir(folder, { recursive: true });
        const file = path.join(folder, `${r.title}.tempo.mid`);
        await fs.promises.writeFile(file, tempoMidi(r.song));
        // And the whole set-up as a DAWproject, for Cubase Pro and Artist (14.0.20 on): one import.
        const project = path.join(folder, `${r.title}.dawproject`);
        await fs.promises.writeFile(project, dawProject(r.lys, r.score, r.song, r.title));
        // And the tempo map as Cubase Pro's own tempo track file: File > Import > Tempo Track replaces the tempo track,
        // where a MIDI file's tempo did not take in a project a DAWproject made (owner's report 2026-11-29).
        const track = path.join(folder, `${r.title}.tempo.smt`);
        await fs.promises.writeFile(track, cubaseTempoTrack(r.song), 'utf8');
        // Its tracks already playing (the tempo changed in the score, say): only the tempo map to import again.
        const tracks = r.song.Parts.flatMap(p => (p.Sung ? [p.Name, p.Name + VOICE_SUFFIX] : [p.Name]));
        // The tempo again when asked for it (the DAW tempo warning) and the tracks are there; else the first steps.
        const made = r.tempoAgain === true && tracks.length > 0 && tracks.filter(t => !r.song.Parts.find(p => p.Name === t)?.Muted).every(t => r.connected.includes(t));
        // (no path put on the clipboard by itself: the steps' panel has a Copy button beside each — owner 2026-11-29)
        await r.guide(made ? cubaseTempoGuide(r.title, file, track) : cubaseGuide(r.title, r.song, file, project));
        return `Cubase: ${r.title}'s tempo map ${file} / ${track} and DAWproject ${project}; the steps are shown`;
    },
    recognizes: host => /^cubase\b/i.test(host.name) || /^cubase/i.test(baseName(host.program)),
};

/** How many instrument tracks Cubase LE makes (the owner found, Cubase LE 16, 2026-11-29). */
export const CUBASE_LE_INSTRUMENT_TRACKS = 8;

// The steps are in English alone: messages are put in the user's language once they and the code have settled
// (owner's decision 2026-11-29). Cubase's menus are named as its English version names them.

/** The steps for Cubase, for the score's parts. */
export function cubaseGuide(title: string, song: LinkSong, tempoFile: string, projectFile?: string): string {
    const rows = song.Parts.flatMap(p => [
        `| ${p.Name} | ${p.Muted ? 'yes (the score does not sound it)' : p.Sung ? 'yes (its voice sings it)' : 'no'} |`,
        ...(p.Sung ? [`| ${p.Name}${VOICE_SUFFIX} | ${p.Muted ? 'yes' : 'no'} |`] : []),
    ]);
    return [
        `# Cubase for ${title}`,
        '',
        ...(projectFile ? [
            '## Cubase Pro or Artist (14.0.20 and later): one import',
            '',
            'In a new, empty project (**File > New Project**: imported into a project that has the tracks already, every track comes twice, each part played by both), **File > Import > DAWproject…**, and paste the path below into the dialog (its Copy button copies it). It makes the tracks with Suonatore on them, each named after its part (a track plays the part of its name: renamed, it plays the part of its new name), mutes them as the score has it, and brings the tempo map and the section markers.',
            '',
            `\`${projectFile}\``,
            '',
            '## Cubase LE or Elements: by hand',
            '',
        ] : []),
        'Cubase cannot be set up from outside, so these steps are done by hand once. Afterwards the tracks play the score, and an edit in VS Code is heard at once.',
        '',
        '1. In Cubase, make a new empty project.',
        '2. For each row below: **Project > Add Track > Instrument**, choose **Suonatore** as the instrument, and give the track the name in the row — Suonatore plays the part of that name. Mute the tracks the row says. The name must be the row\'s exactly — capitals and small letters differ (`Melody` is not `melody`).',
        '',
        '| Track name | Muted |',
        '|---|---|',
        ...rows,
        '',
        // Cubase LE makes 8 instrument tracks at the most (the owner found, LE 16): one part a track.
        ...(rows.length > CUBASE_LE_INSTRUMENT_TRACKS ? [`> **Cubase LE makes ${CUBASE_LE_INSTRUMENT_TRACKS} instrument tracks at the most**, and this score has ${rows.length}. In LE, make the tracks of the parts you most want to hear (a muted one can be left out); Cubase Elements, Artist and Pro make more.`, ''] : []),
        `3. The tempo map: **File > Import > MIDI File…**, paste the file's path below into the dialog (its Copy button copies it), and let Cubase import its tempo track (it carries the score's tempos, meters and section markers; the import makes no notes).`,
        '   Once, before the first import: **Edit > Preferences > MIDI > Import and Export**, under the MIDI file import options, turn **Ignore Tempo Track Events** off — with it on, a MIDI file imported into a project brings no tempo. And let the tempo follow the tempo track, not a fixed tempo (the transport\'s tempo mode).',
        '',
        `   \`${tempoFile}\``,
        '',
        '4. Press play. The preview lights the notes where Cubase is; if the status bar says *DAW tempo*, the tempo track is not the score\'s yet (step 3).',
        '',
        // (owner's request 2026-11-30: a track of Cubase's own instrument stayed silent — its monitor was off. Cubase takes
        // no such track from outside, nor DAWproject a track's MIDI input or monitor: the steps say it.)
        '## A part through one of Cubase\'s instruments',
        '',
        'Suonatore sends its part as MIDI too (its output **The part**), so an instrument of Cubase\'s (HALion Sonic, Groove Agent, …) can play it. For each part (Cubase Pro and Artist; Cubase LE cannot route it):',
        '',
        '1. **Project > Add Track > Instrument**, and choose the instrument (for example HALion Sonic), and a sound in it.',
        '2. In the new track\'s Inspector, set its **MIDI input** to the part\'s Suonatore track, **The part**.',
        '3. Turn the new track\'s **Monitor** on (the speaker button). Without it, Cubase passes the MIDI to the instrument only while the track is selected or armed — it is silent otherwise.',
        '4. On the part\'s Suonatore track, turn Suonatore\'s **Sound** off (its parameter), so the part is heard once, through the new instrument.',
        '',
        '## The preview\'s Play, and Export → MP4 with Cubase\'s sound (Windows)',
        '',
        '1. Install **loopMIDI**, a free virtual MIDI port by Tobias Erichsen: [tobias-erichsen.de/software/loopmidi](https://www.tobias-erichsen.de/software/loopmidi.html) — Suonatore cannot make the port itself (a driver). In loopMIDI, make a port named **Suonatore** (type it as the new port\'s name and press +). Restart Cubase once: it finds the **Suonatore – Bridge** script Suonatore put in its MIDI Remote folder. The preview\'s ▶ then says *Play in Cubase*.',
        '2. For the MP4: in the MixConsole, put **Suonatore Capture** (an Analyzer) in an insert of **Stereo Out**. Export → MP4 then plays Cubase from bar 1 to the end and records what it sounds, under the lit notes; stopping Cubase or clicking the score before the end stops the export.',
    ].join('\n');
}

/** The tempo map alone, for a Cubase whose tracks are made (the score's tempo or meters changed). */
export function cubaseTempoGuide(title: string, tempoFile: string, tempoTrackFile?: string): string {
    return [
        `# Cubase: the tempo map of ${title}, again`,
        '',
        'The score\'s tempo map has changed (its tempos, meters or sections). Cubase cannot be told from outside, so import it again:',
        '',
        ...(tempoTrackFile ? [
            '## Cubase Pro',
            '',
            '**File > Import > Tempo Track…**, and paste the path below into the dialog (its Copy button copies it). It replaces the tempo track and the meters.',
            '',
            `\`${tempoTrackFile}\``,
            '',
            '## Cubase LE, Elements, Artist',
            '',
        ] : []),
        '**File > Import > MIDI File…**, paste the file\'s path below into the dialog (its Copy button copies it), and let Cubase import its tempo track (it replaces the tempo track; the import makes no notes).',
        '',
        `\`${tempoFile}\``,
        '',
        'If the tempo does not change after the import: **Edit > Preferences > MIDI > Import and Export** — turn **Ignore Tempo Track Events** off, and let the tempo follow the tempo track, not a fixed tempo.',
        '',
        'The tracks stay as they are: they already play the score.',
    ].join('\n');
}

/** Every DAW Suonatore knows, in the order a choice lists them. */
export const DAWS: readonly Daw[] = [CUBASE, REAPER];   // (in the alphabet's order: owner's request 2026-12-01)

export interface Found { daw: Daw; program: string }

/** Whether a file is there, without waiting on it: a network path that is not there takes a second or more
 *  (measured 1.2 s), and the extension host must not stop for it. */
export const fileThere = (p: string): Promise<boolean> => fs.promises.access(p).then(() => true, () => false);

/** The DAWs installed on this machine: where their settings or their own installers put them, else where Windows
 *  says they were installed (`registered`, by DAW id — dawRegistry.ts: a folder of the user's choosing), else where a
 *  plugin's hello last said it ran (`remembered`, by DAW id — a DAW installed in a place of its own). Every
 *  place is asked at once; each DAW takes the first of its own that is there. */
export async function findDaws(setting: (daw: Daw, key: string) => string, daws: readonly Daw[] = DAWS, exists: (p: string) => Promise<boolean> = fileThere,
    remembered: Record<string, string> = {}, registered: Record<string, string[]> = {}): Promise<Found[]> {
    const lists = daws.map(daw => [...daw.candidates(key => setting(daw, key)), ...(registered[daw.id] ?? []), ...(remembered[daw.id] ? [remembered[daw.id]] : [])]);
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
