// The instruments without a DAW (docs/host-design.md — a prototype): suonatore-host plays the .lys, a VST3 instrument
// per part or Suonatore's own sound font, and the preview's Play plays it. Which instrument and sound is the text's:
// a part header's `sound "PLUGIN/SOUND"` (owner's decisions 2026-12-01) — written by the commands, stepped through by
// Ctrl+Shift+Up / Down on it (Lily#'s step keys ask this: setSoundStepper), the instrument's window opened from the
// lens above the part.

import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { Host, hostProgram, instrumentsFor, isDrumInstrument, isDrumPart, isOffered, rigFolder, shadowCopy, songMessage, type HostEvent, type Instrument } from './host.ts';
import type { LinkHeard, LinkAudio, LinkSong } from './lily.ts';
import { vst3Folder } from './plugin.ts';
import { parseSound, partHeaders, soundEdit, soundRemoval, soundValue, stepIndex } from './sounds.ts';
import { presetComponent, soundNameOfState, soundOfState, stateNamesSounds } from './stateName.ts';
import { AFTER_LOAD_MS, auditionNotes, later, probeVelocity, soundKind, steadyKind } from './audition.ts';
import { presetPlugins, presetRoots, savedSounds, type SavedSound } from './soundsOnDisk.ts';
import { isDrumHeader, soundChoices, soundValueAt, type KnownInstrument } from './soundCompletion.ts';
import { FAMILY_WORDS, programFamily, SoundFamilies, type SoundFamily } from './soundFamilies.ts';
import { recordHost } from './capture.ts';
import { measureSounds, OctaveBook, octaveLabel, octaveOff, octavesMoved, octavesOf, octaveWords, soundKey, soundKeyOfFile } from './octaves.ts';

export interface InstrumentsApi {
    song(lys: vscode.Uri, options?: { score?: string }): Promise<LinkSong>;
    onDidChangeSong: vscode.Event<vscode.Uri>;
    /** What the preview's mixer hears, and when it changes (Lily#'s request 1, 2026-12-02; absent in a Lily# before it). */
    heard?(lys: vscode.Uri, options?: { score?: string }): Promise<LinkHeard | undefined>;
    onDidChangeHeard?: vscode.Event<vscode.Uri>;
    /** A score's recording as the preview plays it (Lily#'s request 11, 2026-12-03; absent in a Lily# before it). */
    audio?(lys: vscode.Uri, options?: { score?: string }): Promise<LinkAudio | undefined>;
    /** The score the preview of the .lys shows ('' the first, undefined no preview), and when another is chosen or a preview
     *  opens (Lily#'s request 6, 2026-12-02; absent in a Lily# before it). */
    shownScore?(lys: vscode.Uri): string | undefined;
    onDidChangeShownScore?: vscode.Event<vscode.Uri>;
    setDawPlayer(lys: vscode.Uri, player: { name: string; followsPreviewMixer?: boolean; play(q: number, to?: number | null, repeat?: boolean): void; loop?(q: number, to: number | null, repeat: boolean): void; pause?(): void; stop(): void;
        capture?(wav: string, progress: (text: string, fraction: number) => void, cancel: AbortSignal): Promise<void> } | undefined): void;
    setSoundStepper(stepper: { step(lys: vscode.Uri, part: string, current: string, direction: 1 | -1, semitone: boolean): Promise<{ value: string | null; message: string }> } | undefined): void;
    /** What sounds Lily#'s auditions — a note the caret lands on, typed or stepped — in the part's `sound` (Lily#'s link.ts
     *  Auditioner, 2026-12-02); absent in a Lily# before it. */
    setAuditioner?(auditioner: Auditioner | undefined): void;
    /** What the preview's Play wakes when no player plays the file (Lily#'s request 3, 2026-12-02; absent in a Lily# before it). */
    setPlayerStarter?(starter: { name: string; wants(lys: vscode.Uri): boolean; start(lys: vscode.Uri, progress?: Progress): Promise<void> } | undefined): void;
    /** What renders the parts' stems in their VST3 sounds (Lily#'s stems.ts StemRenderer, 2026-12-13); absent in a Lily# before it. */
    setStemRenderer?(renderer: StemRenderer | undefined): void;
}

/** Lily#'s StemRenderer (its stems.ts): the parts a .lys wants rendered here (the text alone, at once), and each rendered —
 *  a 48 kHz float stereo WAV, sample 0 at quarter 0 — or why not (Lily# renders that part in its sound font). */
export interface StemRenderer {
    name: string;
    wants(lys: vscode.Uri, score: string | undefined): string[];
    render(lys: vscode.Uri, options: { score: string | undefined; parts: string[]; signal?: AbortSignal;
        onProgress?(p: { done: number; total: number; part?: string; text: string }): void }): Promise<{ part: string; file?: string; at: number; why?: string }[]>;
    onDidChange?: vscode.Event<vscode.Uri>;
}

/** How far the sounds of a waking host are (Lily#'s requests 4 and 7, 2026-12-02): how many of how many are loaded, and a part's
 *  — its load begun, done (heard from it as it answers, the score playing), or failed (none such, or its sound not read). */
export type Progress = (p: { done: number; total: number; part?: string; state?: 'loading' | 'ready' | 'failed' }) => void;

/** Lily#'s Auditioner: answered at once — an audition never waits for the host (Lily#'s owner's decision 2026-12-02). */
export interface Auditioner {
    has(lys: vscode.Uri): boolean;
    audition(lys: vscode.Uri, part: string, sound: string, notes: readonly { key: number; atMs: number; lengthMs: number }[]): boolean;
    /** The caret on the part's `sound "…"`: the sound heard in what suits it (Lily#'s 2026-12-02). */
    hearSound?(lys: vscode.Uri, part: string, sound: string): boolean;
}

interface Running {
    host: Host;
    uri: vscode.Uri;
    key: string;
    /** The sound each part was given (the text's `sound`, null for none): what changes is assigned anew. */
    applied: Map<string, string | null>;
    /** The assignments in turn (a song's change and a step must not cross). */
    chain: Promise<unknown>;
    /** The last sound heard in each part's open window (kept once). */
    heard: Map<string, string>;
    /** The song the host plays now (its notes: where a part's audition is heard — a sound changed changes none). */
    song: LinkSong;
    /** Its score: the one the preview shows (Lily#'s request 6); null the first. */
    score: string | null;
    /** Its sounds being loaded as it started (it plays meanwhile: each part on the sound font till its own is there). */
    loads: Promise<void>;
    /** Each part's sound as the octaves know it (octaves.ts): its keys moved anew when that sound's octave is known. */
    octaveSounds: Map<string, OctaveSound>;
}
/** A part's sound as the octaves know it: its key in the tables, and its family (octavesMoved). */
interface OctaveSound { key: string; family: SoundFamily | null }

/** The page of free VST3 instruments (owner's decision 2026-12-01: on Lily#'s site, mended there without a new release of the
 *  extension; docs/free-instruments-2026-12-01.md has what was checked). */
export const FREE_INSTRUMENTS_PAGE = 'https://yotsuda.github.io/LilySharp/instruments.html#free';
const FREE_INSTRUMENTS_LABEL = 'Get a Free Instrument';
/** The guide to Keep Every Sound, on the same page. */
const KEEP_EVERY_SOUND_PAGE = 'https://yotsuda.github.io/LilySharp/instruments.html#keep';
/** Keep Every Sound: the same sound this many times in a row — its name again, or no new state — is the list's end (Enter
 *  loading the last again). */
const REPEATS_AT_END = 4;

/** A host's load told in its parts: the instrument loaded, the sound looked for by its name, its file read, the instrument given it. */
function loadParts(loaded: Record<string, unknown>): string {
    return `instrument ${String(loaded.instrumentMs)}, search ${String(loaded.searchMs)}, file ${String(loaded.readMs)}, sound ${String(loaded.presetMs)} ms`;
}

/** A note to hear a sound by: the middle of the part's notes, else middle C. */
export function auditionKey(song: LinkSong | undefined, part: string): number {
    const keys = song?.Parts.find(p => p.Name === part)?.Notes.map(n => n.Key).sort((a, b) => a - b) ?? [];
    return keys.length > 0 ? keys[Math.floor(keys.length / 2)] : 60;
}

export function setUpInstruments(context: vscode.ExtensionContext, api: InstrumentsApi, log: (s: string) => void, pathKey: (p: string) => string): void {
    let running: Running | undefined;
    let instruments: Instrument[] | undefined;
    const warnedDrums = new Set<string>();   // (file and part: a drum instrument on a part that is not one, said once)
    // The step keys' list of a plugin's sounds read again from the disk (a sound saved: set below, by the step keys).
    let forgetSounds: (plugin: string) => void = () => undefined;
    const lensChanged = new vscode.EventEmitter<void>();
    context.subscriptions.push(lensChanged);
    // Whether each instrument's state names its sound (stateName.ts), by its name in lower case — remembered across
    // windows: where it does, closing its window names the sound, and the Save Sound lens is not shown (owner 2026-12-01).
    const readable = new Map<string, boolean>(Object.entries(context.globalState.get<Record<string, boolean>>('soundNamesReadable') ?? {}));
    const learn = (plugin: string, state: Uint8Array) => {
        const key = plugin.toLowerCase(), now = stateNamesSounds(state);
        if (!plugin || readable.get(key) === now) { return; }
        readable.set(key, now);
        void context.globalState.update('soundNamesReadable', Object.fromEntries(readable));
        lensChanged.fire();
    };

    const activeLys = () => {
        const editor = vscode.window.activeTextEditor;
        const doc = editor?.document.languageId === 'lilysharp' ? editor.document
            : vscode.workspace.textDocuments.find(d => d.languageId === 'lilysharp' && d.uri.scheme === 'file');
        return doc?.uri.scheme === 'file' ? doc.uri : undefined;
    };
    /** What the preview's mixer hears of the .lys (Lily#'s request 1, 2026-12-02): undefined — no preview of it open, or a
     *  Lily# before it — and the host plays by the score's mix. */
    const heardIn = async (uri: vscode.Uri, score: string | null): Promise<LinkHeard | undefined> => {
        try { return await api.heard?.(uri, scoreOption(score)); } catch (e) { log(`host: what the preview hears — ${e instanceof Error ? e.message : String(e)}`); return undefined; }
    };
    /** The score's recording (Lily#'s request 11, 2026-12-03): the host plays on its bars, and plays it; undefined — on the
     *  score's tempo. */
    const recordingIn = async (uri: vscode.Uri, score: string | null): Promise<LinkAudio | undefined> => {
        try { return await api.audio?.(uri, scoreOption(score)); } catch (e) { log(`host: the recording — ${e instanceof Error ? e.message : String(e)}`); return undefined; }
    };
    /** The song as the host takes it: by what the preview hears, on the recording's bars. */
    const hostSong = async (uri: vscode.Uri, score: string | null, song: LinkSong) => {
        const [heard, recording] = await Promise.all([heardIn(uri, score), recordingIn(uri, score)]);
        return songMessage(song, heard, recording);
    };
    /** The score the host plays: the one the preview shows (Lily#'s request 6, 2026-12-02 — owner's report: an English score's
     *  Play sang the first score's Japanese words); null the first, as with no preview. */
    const shownScore = (uri: vscode.Uri): string | null => api.shownScore?.(uri) || null;
    const scoreOption = (score: string | null) => (score ? { score } : undefined);
    const closeHost = () => {
        if (!running) { return; }
        api.setDawPlayer(running.uri, undefined);
        running.host.dispose();
        running = undefined;
        lensChanged.fire();
    };
    // The VST3 instruments: the host's scan remembered across windows (owner's log 2026-12-01: the scan was half a second
    // of the first step key's wait), each still where it was; looked for anew when one asked for is not among them (a new
    // instrument) or one remembered is gone. The `sound "…"` completion lists them without starting the host.
    const remembered = (): Instrument[] | undefined => {
        const list = context.globalState.get<Instrument[]>('instruments');
        return list && list.length > 0 && list.every(i => typeof i.path === 'string' && fs.existsSync(i.path)) ? list : undefined;
    };
    let scanned = false;   // (this window's own scan done: what it found is what there is)
    const scan = async (h: Host, fresh = false): Promise<Instrument[]> => {
        if (!fresh) { instruments ??= remembered(); }
        if (!instruments || fresh) {
            const found = await h.ask({ cmd: 'scan' }, 'instruments');
            instruments = found.list as Instrument[];
            scanned = true;
            for (const p of found.problems as string[]) { log(`host: ${p}`); }
            log(`host: ${instruments.length} VST3 instrument(s) found in ${String(found.ms)} ms`);
            void context.globalState.update('instruments', instruments);
            if (instruments.length === 0) {
                void vscode.window.showInformationMessage('Suonatore: no VST3 instrument is installed on this PC — the parts play Lily#\'s sound font. Some instruments are free.', FREE_INSTRUMENTS_LABEL)
                    .then(choice => { if (choice) { void vscode.commands.executeCommand('suonatore.getFreeInstrument'); } });
            }
        }
        return instruments;
    };
    const instrumentNamed = async (h: Host, name: string) => {
        const named = (list: Instrument[]) => list.find(i => i.name.toLowerCase() === name.toLowerCase());
        return named(await scan(h)) ?? (scanned ? undefined : named(await scan(h, true)));
    };

    /** An instrument not met before: its state asked for, to learn whether it names its sounds. */
    const probe = async (r: Running, part: string, plugin: string) => {
        if (!plugin || readable.has(plugin.toLowerCase())) { return; }
        try {
            const saved = await r.host.ask({ cmd: 'saveState', part }, 'stateSaved');
            learn(plugin, await fs.promises.readFile(String(saved.state)));
        } catch { /* learnt another time */ }
    };

    /** One assignment, in turn with the others. */
    const inTurn = <T>(r: Running, f: () => Promise<T>): Promise<T> => {
        const next = r.chain.then(f, f);
        r.chain = next.catch(() => undefined);
        return next;
    };

    /** The parts' `sound`s as the text now has them, given to the host where they changed. */
    /** `progress`: how many of the sounds to load are loaded (Lily#'s request 4, 2026-12-02: the bar over the preview's Play
     *  as the host wakes) — told once the count is known, then as each is done (loaded or not); a part back to Lily#'s sound
     *  font is none of them. */
    const applySounds = (r: Running, song: LinkSong, skip: ReadonlySet<string> = new Set(), progress?: Progress) => inTurn(r, async () => {
        const total = song.Parts.filter(p => !skip.has(p.Name) && p.Sound && (r.applied.get(p.Name) ?? null) !== p.Sound).length;
        let done = 0;
        const tell = (part?: string, state?: 'loading' | 'ready' | 'failed') => {
            try { progress?.({ done, total, ...(part !== undefined ? { part, state } : {}) }); } catch { /* the preview's to mind */ }
        };
        tell();
        for (const p of song.Parts) {
            if (skip.has(p.Name)) { continue; }
            const want = p.Sound;
            if ((r.applied.get(p.Name) ?? null) === want) { continue; }
            r.applied.set(p.Name, want);
            if (!want) {
                r.octaveSounds.delete(p.Name);
                await r.host.ask({ cmd: 'assign', part: p.Name, plugin: null, sound: '' }, 'loaded');
                continue;
            }
            // (one at a time: a plugin is made on the host's main thread, and HALion's instances share their loading)
            tell(p.Name, 'loading');
            let ok = false;
            try { ok = await loadSound(r, p, want); } finally { done++; tell(p.Name, ok ? 'ready' : 'failed'); }
        }
    });

    /** One part's sound given to the host: the instrument found, the sound's file, loaded. False: no such instrument, or its
     *  sound not read. */
    const loadSound = async (r: Running, p: LinkSong['Parts'][number], want: string): Promise<boolean> => {
        const { plugin, preset } = parseSound(want);
        const inst = await instrumentNamed(r.host, plugin);
        if (!inst) {
            void vscode.window.showWarningMessage(`Suonatore: ${p.Name} — no VST3 instrument named "${plugin}" on this machine; it plays Lily#'s sound font.`);
            return false;
        }
        // (said of notes that are not a kit's: a part with none yet — `part kit { clef percussion }` — is no melody)
        if (isDrumInstrument(inst) && p.Notes.length > 0 && !isDrumPart(p) && !warnedDrums.has(`${r.key}\n${p.Name}`)) {
            warnedDrums.add(`${r.key}\n${p.Name}`);
            void vscode.window.showWarningMessage(`Suonatore: ${p.Name} — ${inst.name} is a drum instrument: it sounds a kit's keys alone (about 35 to 81), and a melody on it is hardly heard. It is meant for a drum part.`);
        }
        // The sound's file found here, from the step keys' list (folder names alone — fast): by its name the host looks
        // through every preset folder, opening each file, and took 7 s on the owner's OneDrive (2026-12-01's log).
        const file = preset ? (await soundsOf(plugin)).find(s => s.name.toLowerCase() === preset.toLowerCase())?.file : undefined;
        log(`host: ${p.Name} — loading ${want}`);
        const { sound: octaveSound, semitones } = await shiftFor(inst, plugin, preset, file, p.Name);
        r.octaveSounds.set(p.Name, octaveSound);
        const loaded = await r.host.ask({ cmd: 'assign', part: p.Name, plugin: inst.path, uid: inst.uid, sound: want,
            ...(file ? { preset: file } : { presetName: preset }), show: false, shift: semitones }, 'loaded');
        if (semitones) { log(`host: ${p.Name} — its keys moved ${semitones} semitones (${want})`); }
        // (the part on Suonatore's sound font till then; while the score plays, handed to the sound once it answers — Lily#'s request 10)
        log(`host: ${p.Name} — ${want} (${String(loaded.ms)} ms${loaded.restored ? ', as it was left' : ''}: ${loadParts(loaded)})${loaded.handing ? ' — the score playing: heard from the sound font till it answers' : ''}`);
        if (loaded.problem) { void vscode.window.showWarningMessage(`Suonatore: ${p.Name} — ${String(loaded.problem)}.`); }
        await probe(r, p.Name, inst.name);
        return !loaded.problem && !!loaded.name;
    };

    /** The host for the .lys, started if it is not. `coming`: parts whose sound is about to be given by the caller (a step
     *  key's) — not loaded here: the sound before it was restored for nothing, and HALion, reading its samples behind the
     *  scenes, held the next sound back 7 s after a while untouched (owner's report and log, 2026-12-01). */
    const openHost = async (uri: vscode.Uri, coming: ReadonlyMap<string, string> = new Map()): Promise<Running | undefined> => {
        try {
            const r = await startHost(uri, coming);
            await r.loads;   // (a command's next step — a window, a sound saved — on the sounds loaded)
            return r;
        } catch (e) {
            void vscode.window.showErrorMessage(e instanceof Error ? e.message : String(e));
            return undefined;
        }
    };
    /** openHost's work: what went wrong thrown, in words for the user (the preview's Play says them — setPlayerStarter). A
     *  host still starting for the file is waited for: it is the preview's player once its sounds are loaded. */
    let starting: { key: string; done: Promise<Running> } | undefined;
    const startHost = (uri: vscode.Uri, coming: ReadonlyMap<string, string> = new Map(), progress?: Progress): Promise<Running> => {
        const key = pathKey(uri.fsPath);
        if (starting?.key === key) { return starting.done; }
        if (running?.key === key && running.host.alive) { return Promise.resolve(running); }
        const done = launchHost(uri, key, coming, progress);
        const mine = { key, done };
        starting = mine;
        void done.finally(() => { if (starting === mine) { starting = undefined; } }).catch(() => undefined);
        return done;
    };
    const launchHost = async (uri: vscode.Uri, key: string, coming: ReadonlyMap<string, string>, progress?: Progress): Promise<Running> => {
        closeHost();
        const program = hostProgram(context.extensionPath);
        const bundle = path.join(vst3Folder(), 'Suonatore.vst3');
        if (!program) { throw new Error('Suonatore: no suonatore-host.exe in this build.'); }
        if (!fs.existsSync(bundle)) { throw new Error(`Suonatore: the plugin is not installed (${bundle}).`); }
        const score = shownScore(uri);
        const song = await api.song(uri, scoreOption(score));
        if (song.Error) { throw new Error(`Suonatore: the score has errors — ${song.Error}`); }
        const message = await hostSong(uri, score, song);
        const h = new Host(shadowCopy(program, path.join(context.globalStorageUri.fsPath, 'host')), bundle, log);
        h.onEvent = (e: HostEvent) => {
            if (e.event === 'editorClosed' && running?.host === h) { void reflectWindow(running, String(e.part), String(e.state)).catch(err => log(`host: ${String(err)}`)); }
            if (e.event === 'stateChanged' && running?.host === h) { void keepHeard(running, String(e.part), String(e.state)).catch(err => log(`host: ${String(err)}`)); }
            if (e.event === 'log') { log(`host: ${String(e.text)}`); }
            if (e.event === 'error') { log(`host: ${String(e.message)}`); void vscode.window.showWarningMessage(`Suonatore Host: ${String(e.message)}`); }
        };
        h.onExit = code => {
            log(`host: ended (${code})`);
            if (running?.host === h) { api.setDawPlayer(uri, undefined); running = undefined; lensChanged.fire(); }
        };
        try {
            const ready = await h.ready;
            log(`host: ${String(ready.sampleRate)} Hz, blocks of ${String(ready.block)}, ${String(ready.latencyMs)} ms to the speakers`);
            await h.ask({ cmd: 'open', lys: uri.fsPath, score, rig: rigFolder(uri.fsPath), ...message }, 'opened');
        } catch (e) {
            h.dispose();
            throw new Error(`Suonatore Host could not start — ${e instanceof Error ? e.message : String(e)}`);
        }
        const r: Running = { host: h, uri, key, applied: new Map(coming), chain: Promise.resolve(), heard: new Map(), song, score, loads: Promise.resolve(), octaveSounds: new Map() };
        running = r;
        lensChanged.fire();
        // The preview's player at once, the sounds loaded behind it (Lily#'s question 7, owner's choice 2026-12-02): a part plays
        // Suonatore's sound font till its VST3 sound is loaded and answers, then that (the host hands it over as the score plays —
        // engine.h Track::handing; a held note rings on in the sound font to its end, the next is the instrument's).
        api.setDawPlayer(uri, {
            name: 'Suonatore',
            // (no mixer of its own: it plays as the preview's mixer is set — the preview says so above its faders)
            followsPreviewMixer: true,
            // (each told in the log: Lily#'s request 9, 2026-12-02)
            play: (q, to, repeat) => { log(`player: play ${q}${to != null ? ` to ${to}` : ''}${repeat ? ' repeat' : ''}`); h.send({ cmd: 'play', q, to: to ?? null, repeat: repeat === true }); },
            loop: (q, to, repeat) => { log(`player: loop ${q}${to != null ? ` to ${to}` : ''}${repeat ? ' repeat' : ''}`); h.send({ cmd: 'loop', q, to, repeat }); },
            pause: () => { log('player: pause'); h.send({ cmd: 'pause' }); },
            stop: () => { log('player: stop'); h.send({ cmd: 'stop' }); },
            // Its own sound for an MP4 (owner's report 2026-12-03: the MP4 had no VST3 sound — no capture, so Lily# made it with
            // its sound font): the sounds loaded first, then the score played from quarter 0 to its end and TAIL_S on, and
            // the mix written as it plays (main.cpp `record`). Heard as it is recorded, as a DAW's is.
            capture: async (wav, progress, cancel) => {
                await r.loads;
                const song = r.song;
                log(`player: recording its sound for an MP4 into ${wav}`);
                try {
                    await recordHost(h, song, wav, progress, cancel);
                    log('player: recorded');
                } catch (e) {
                    log(`player: not recorded — ${e instanceof Error ? e.message : String(e)}`);
                    throw e;
                }
            },
        });
        // (the song may be the text before the step key's change: a part a step gives its sound is left to it)
        r.loads = applySounds(r, song, new Set(coming.keys()), progress).catch(e => log(`host: the sounds — ${e instanceof Error ? e.message : String(e)}`));
        return r;
    };

    /** The parts' stems in their VST3 sounds (owner's request 2026-12-13, through Hanamichi: Lily#'s renderStems to give a part
     *  with a `sound` in that sound — host-design.md §4.9): a host of its own, `--offline` (no sound card; its plugins told they
     *  are processed offline), the score's song, each part's sound loaded as Play loads it (its octave too, the rig as Play left
     *  it — copied, not shared), then rendered as fast as it goes, each part into dir/PART.wav. Dry: no mixer, `mix` or score
     *  line on them (Lily#'s answer). `only`: those parts alone (else every part with a sound). `onEvent`: the host's events
     *  as they come (`rendering`: its stages and place; `loaded`: a sound loaded). Lily#'s renderStems asks through
     *  setStemRenderer (below); `suonatore._renderStems` drives it by hand. */
    const renderStemsWithHost = async (uri: vscode.Uri, dir: string, score: string | null, onEvent?: (e: HostEvent) => void, realtime = false,
        only?: readonly string[], signal?: AbortSignal, given?: LinkSong): Promise<HostEvent> => {
        const program = hostProgram(context.extensionPath);
        const bundle = path.join(vst3Folder(), 'Suonatore.vst3');
        if (!program) { throw new Error('Suonatore: no suonatore-host.exe in this build.'); }
        if (!fs.existsSync(bundle)) { throw new Error(`Suonatore: the plugin is not installed (${bundle}).`); }
        const song = given ?? await api.song(uri, scoreOption(score));
        if (song.Error) { throw new Error(`Suonatore: the score has errors — ${song.Error}`); }
        const rig = path.join(dir, '.rig');
        await fs.promises.rm(rig, { recursive: true, force: true });
        if (fs.existsSync(rigFolder(uri.fsPath))) { await fs.promises.cp(rigFolder(uri.fsPath), rig, { recursive: true }); }
        const h = new Host(shadowCopy(program, path.join(context.globalStorageUri.fsPath, 'host')), bundle, log, ['--offline']);
        h.onEvent = e => {
            if (e.event === 'log') { log(`stems: ${String(e.text)}`); }
            onEvent?.(e);
        };
        const cancel = () => { h.send({ cmd: 'renderCancel' }); };
        signal?.addEventListener('abort', cancel);
        try {
            await h.ready;
            // (the parts with a sound alone: no track, no hello, for the others — a sung part's voice not sung for this)
            const parts = song.Parts.filter(p => p.Sound && (!only || only.includes(p.Name))).map(p => p.Name);
            const message = songMessage(song);
            await h.ask({ cmd: 'open', lys: uri.fsPath, score, rig, ...message, parts: message.parts.filter(t => parts.includes(t.name)) }, 'opened');
            for (const p of song.Parts) {
                if (!p.Sound || !parts.includes(p.Name)) { continue; }
                if (signal?.aborted) { throw new Error('cancelled'); }
                const { plugin, preset } = parseSound(p.Sound);
                const inst = await instrumentNamed(h, plugin);
                if (!inst) { continue; }   // (the host says so: no instrument)
                const file = preset ? (await soundsOf(plugin)).find(s => s.name.toLowerCase() === preset.toLowerCase())?.file : undefined;
                const { semitones } = await shiftFor(inst, plugin, preset, file, p.Name);
                const loaded = await h.ask({ cmd: 'assign', part: p.Name, plugin: inst.path, uid: inst.uid, sound: p.Sound,
                    ...(file ? { preset: file } : { presetName: preset }), show: false, shift: semitones }, 'loaded');
                log(`stems: ${p.Name} — ${p.Sound} (${String(loaded.ms)} ms${semitones ? `, its keys moved ${semitones} semitones` : ''})${loaded.problem ? ` — ${String(loaded.problem)}` : ''}`);
            }
            if (signal?.aborted) { throw new Error('cancelled'); }
            return await h.ask({ cmd: 'render', dir, parts, realtime }, 'rendered', 60 * 60000);
        } finally {
            signal?.removeEventListener('abort', cancel);
            h.dispose();
        }
    };

    // Lily#'s renderStems asks here for the parts with a `sound` (owner's request 2026-12-13, through Hanamichi: the stage's
    // music in the parts' VST3 sounds). Rendered once for what it is: the song, the parts asked, their sounds, the rig's state
    // and the octaves (`stemsChanged` counts what else can change them — an octave set, a sound's state saved), and kept
    // under globalStorage/stems till it changes.
    const stemsChanged = new vscode.EventEmitter<vscode.Uri>();
    context.subscriptions.push(stemsChanged);
    let stemsGeneration = 0;
    const stemsChangedFor = (uri: vscode.Uri | undefined) => { stemsGeneration++; if (uri) { stemsChanged.fire(uri); } };
    const rigDigest = async (uri: vscode.Uri): Promise<string> => {
        const folder = rigFolder(uri.fsPath);
        const hash = createHash('sha1');
        try {
            for (const name of (await fs.promises.readdir(folder)).sort()) {
                hash.update(name);
                hash.update(await fs.promises.readFile(path.join(folder, name)));
            }
        } catch { /* no rig */ }
        return hash.digest('hex');
    };
    api.setStemRenderer?.({
        name: 'Suonatore',
        wants: lys => {
            if (lys.scheme !== 'file') { return []; }
            const open = vscode.workspace.textDocuments.find(d => d.uri.toString() === lys.toString());
            let text: string;
            try { text = open ? open.getText() : fs.readFileSync(lys.fsPath, 'utf8'); } catch { return []; }
            return partHeaders(text).filter(h => h.sound !== null).map(h => h.part);
        },
        render: async (lys, { score, parts, signal, onProgress }) => {
            const s = score ?? null;
            const song = await api.song(lys, scoreOption(s));
            if (song.Error) { throw new Error(`the score has errors — ${song.Error}`); }
            const digest = createHash('sha1').update(JSON.stringify({ song, parts, octaves: stemsGeneration, rig: await rigDigest(lys), host: hostProgram(context.extensionPath) }))
                .digest('hex').slice(0, 16);
            const dir = path.join(context.globalStorageUri.fsPath, 'stems', createHash('sha1').update(`${pathKey(lys.fsPath)}|${s ?? ''}`).digest('hex').slice(0, 16));
            const keptFile = path.join(dir, 'kept.json');
            try {
                const kept = JSON.parse(await fs.promises.readFile(keptFile, 'utf8')) as { digest: string; results: { part: string; file?: string; at: number; why?: string }[] };
                if (kept.digest === digest && kept.results.every(r => !r.file || fs.existsSync(r.file))) {
                    log(`stems: ${path.basename(lys.fsPath)} — as rendered before`);
                    return kept.results;
                }
            } catch { /* not rendered yet */ }
            await fs.promises.rm(dir, { recursive: true, force: true });
            await fs.promises.mkdir(dir, { recursive: true });
            const withSound = new Set(song.Parts.filter(p => p.Sound).map(p => p.Name));
            const asked = parts.filter(p => withSound.has(p));
            const total = asked.length + 1;   // (each sound loaded, then the rendering)
            let loaded = 0;
            onProgress?.({ done: 0, total, text: 'Suonatore: starting its host' });
            const t0 = Date.now();
            const done = await renderStemsWithHost(lys, dir, s, e => {
                if (e.event === 'loaded') { loaded++; onProgress?.({ done: Math.min(loaded, asked.length), total, part: String(e.part), text: `Suonatore: ${String(e.part)} — ${String(e.sound)} loaded` }); }
                if (e.event === 'rendering' && e.stage === 'playing' && typeof e.q === 'number' && typeof e.of === 'number' && e.of > 0) {
                    onProgress?.({ done: asked.length + Math.min(1, e.q / e.of), total, text: `Suonatore: rendering ${Math.round(100 * Math.min(1, e.q / e.of))}%` });
                }
            }, false, asked, signal, song);
            if (done.state === 'cancelled' || signal?.aborted) { throw new Error('cancelled'); }
            const files = (done.files ?? {}) as Record<string, string>;
            const failed = (done.failed ?? {}) as Record<string, string>;
            const results = parts.map(part => files[part] ? { part, file: files[part], at: 0 }
                : { part, at: 0, why: failed[part] ?? (withSound.has(part) ? `Suonatore did not render ${part}` : `${part} has no sound "…" in this score`) });
            log(`stems: ${path.basename(lys.fsPath)} — ${results.filter(r => r.file).length} of ${parts.length} parts rendered in ${Date.now() - t0} ms`
                + results.filter(r => r.why).map(r => `; ${r.part}: ${r.why}`).join(''));
            await fs.promises.writeFile(keptFile, JSON.stringify({ digest, results }));
            return results;
        },
        onDidChange: stemsChanged.event,
    });
    context.subscriptions.push({ dispose: () => api.setStemRenderer?.(undefined) });
    // (`realtime`: paced as a sound card would, to hear what offline changes)
    context.subscriptions.push(vscode.commands.registerCommand('suonatore._renderStems', (lys: string, dir: string, score?: string, realtime?: boolean) =>
        renderStemsWithHost(vscode.Uri.file(lys), dir, score ?? null, undefined, realtime === true)));

    /** The part's `sound` written into the document (or taken away: null). */
    const writeSound = async (uri: vscode.Uri, part: string, value: string | null) => {
        const doc = await vscode.workspace.openTextDocument(uri);
        const text = doc.getText();
        const e = value === null ? soundRemoval(text, part) : soundEdit(text, part, value);
        if (!e) { return false; }
        const edit = new vscode.WorkspaceEdit();
        edit.replace(uri, new vscode.Range(doc.positionAt(e.start), doc.positionAt(e.end)), e.newText);
        return vscode.workspace.applyEdit(edit);
    };

    // An instrument's window closed: the sound chosen in it, into the text (owner's question 2026-12-01 — the right
    // name). Its state says the name (stateName.ts): saved as a sound of that name (so the step keys reach it again) and
    // the header names it. A plugin whose state says none: kept for this song (the rig), and, while the header names no
    // sound of it, a name asked for.
    const reflectWindow = (r: Running, part: string, stateFile: string) => inTurn(r, async () => {
        stemsChangedFor(r.uri);   // (the sound as its window left it: the stems rendered before are not it)
        const doc = await vscode.workspace.openTextDocument(r.uri);
        const current = partHeaders(doc.getText()).find(x => x.part === part)?.sound?.value ?? r.applied.get(part) ?? '';
        const { plugin, preset } = parseSound(current);
        let name: string | null = null;
        let empty = false;
        try {
            const state = await fs.promises.readFile(stateFile);
            learn(plugin, state);
            ({ name, empty } = soundOfState(state));
        } catch { /* no state: nothing to read */ }
        // (closed with no sound chosen — HALion Sonic's Init: nothing to name, nothing to ask; owner's report 2026-12-01,
        // it wrote sound "HALion Sonic/attributes")
        if (empty) { return; }
        if (name) {
            if (name === preset) { return; }
            const saved = await r.host.ask({ cmd: 'savePreset', part, name }, 'presetSaved');
            forgetSounds(plugin);
            r.applied.set(part, String(saved.sound));
            // (a sound chosen in the window: its octave as for any)
            const inst = await instrumentNamed(r.host, plugin);
            if (inst) {
                const { sound: octaveSound, semitones } = await shiftFor(inst, plugin, name, String(saved.file), part);
                r.octaveSounds.set(part, octaveSound);
                r.host.send({ cmd: 'shift', part, semitones });
            }
            await writeSound(r.uri, part, String(saved.sound));
            vscode.window.setStatusBarMessage(`$(check) Suonatore: ${part} — sound "${String(saved.sound)}"`, 5000);
            return;
        }
        if (!preset && plugin) {
            void vscode.window.showInformationMessage(`Suonatore: ${part} — the sound chosen in ${plugin} is kept for this song. Give it a name to see it in the text and to step to it.`, 'Save Sound…')
                .then(choice => { if (choice) { void vscode.commands.executeCommand('suonatore.saveSound', r.uri, part); } });
        }
    });

    // A sound heard in an open window (owner's decision 2026-12-01): kept in the plugin's Heard folder when no sound of
    // its name is kept yet — the step keys reach every sound tried, without a name typed; the text untouched until the
    // window closes (reflectWindow).
    /** The sound's name, and whether it was kept now (not: kept before, or nameless). */
    const keepHeard = async (r: Running, part: string, stateFile: string): Promise<{ name: string | null; kept: boolean }> => {
        let name: string | null = null;
        try {
            const state = await fs.promises.readFile(stateFile);
            learn(parseSound(r.applied.get(part) ?? '').plugin, state);
            name = soundNameOfState(state);
        } catch { /* gone */ }
        if (!name || r.heard.get(part) === name) { return { name, kept: false }; }
        r.heard.set(part, name);
        const saved = await inTurn(r, () => r.host.ask({ cmd: 'savePreset', part, name, heard: true }, 'presetSaved'));
        if (!saved.skipped) {
            forgetSounds(parseSound(r.applied.get(part) ?? '').plugin);
            log(`host: heard ${name} — kept in ${String(saved.file)}`);
            vscode.window.setStatusBarMessage(`$(save) Suonatore: ${name} kept (Heard)`, 3000);
        }
        return { name, kept: !saved.skipped };
    };

    // The step keys on a `sound` (Lily# asks): the instrument's saved sounds in turn. The text moves at once — the next
    // sound found on the disk (soundsOnDisk.ts) — and the sound follows: the host started if it is not, the sound loaded
    // and heard (owner's request 2026-12-01: the text waited for the VST to start). Keys pressed on and on: the last
    // sound alone is loaded.
    const sounds = new Map<string, Promise<SavedSound[]>>();   // (by plugin, in lower case; forgotten when one is saved)
    const roots = presetRoots();
    const soundsOf = (plugin: string) => {
        const key = plugin.toLowerCase();
        let list = sounds.get(key);
        if (!list) { list = roots.then(rs => savedSounds(plugin, rs)); sounds.set(key, list); }
        return list;
    };
    // What family each saved sound is of — the drum kits a drum part's completion offers, the sounds a part's step goes through
    // (soundFamilies.ts): read once, kept on the disk; looked over a little after the start, so the first step does not wait.
    const soundFamilies = new SoundFamilies(path.join(context.globalStorageUri.fsPath, 'sound-families.json'));
    forgetSounds = plugin => { sounds.delete(plugin.toLowerCase()); soundFamilies.forget(); };

    // A sound's octave (octaves.ts): the keys moved by it on their way to that sound. What is known — the carried table, what
    // was measured here, what was set by hand — at once; a sound not known yet is measured in a host of its own (one sound at a
    // time, unheard: some seconds), and its parts moved once it is.
    const octaves = new OctaveBook(path.join(context.globalStorageUri.fsPath, 'octaves.json'));
    const keyOfFile = new Map<string, Promise<string>>();   // (a saved sound's key, by its file: read once)
    const soundKeyOf = (plugin: string, name: string, file: string | undefined): Promise<string> => {
        if (!file) { return Promise.resolve(soundKey(plugin, name, null)); }
        let k = keyOfFile.get(file);
        if (!k) { k = soundKeyOfFile(plugin, name, file); keyOfFile.set(file, k); }
        return k;
    };
    const toMeasure: { key: string; inst: Instrument; file: string; name: string }[] = [];
    const measuring = new Set<string>();
    let measurer: Promise<void> | undefined;
    const drainMeasures = async () => {
        const program = hostProgram(context.extensionPath);
        for (let m = toMeasure.shift(); m; m = toMeasure.shift()) {
            const one = m;
            try {
                if (!program) { break; }
                await measureSounds(shadowCopy(program, path.join(context.globalStorageUri.fsPath, 'host')), one.inst.path, one.inst.uid, [one.file], async r => {
                    if (r.error) { log(`octave: ${one.name} — not measured (${r.error})`); return; }
                    const n = octavesOf(r.keys ?? []);
                    log(`octave: ${one.name} — ${n === null ? 'no octave to tell (left as it is)' : octaveWords(n)}, measured in ${String(r.ms)} ms `
                        + `(${(r.keys ?? []).map(([k, s]) => `${k}→${s === null ? '-' : s.toFixed(1)}`).join(' ')})`);
                    await octaves.set(one.key, { octaves: n, how: 'measured' });
                    const moved = octavesMoved({ octaves: n, how: 'measured' }, await familyOf(one.name, one.file));
                    if (n) { vscode.window.setStatusBarMessage(`$(arrow-both) Suonatore: ${one.name} sounds ${octaveOff(n)} — ${moved ? `its keys moved ${octaveWords(moved)}` : 'its keys not moved (as its maker made it)'}`, 8000); }
                    octaveKnown(one.key);
                });
            } catch (e) {
                log(`octave: ${one.name} — not measured (${e instanceof Error ? e.message : String(e)})`);
            } finally {
                measuring.delete(one.key);
            }
        }
    };
    const measureOctave = (key: string, inst: Instrument, file: string, name: string) => {
        if (measuring.has(key)) { return; }
        measuring.add(key);
        toMeasure.push({ key, inst, file, name });
        measurer ??= drainMeasures().finally(() => { measurer = undefined; if (toMeasure.length > 0) { measurer = drainMeasures(); } });
    };
    const familyOf = async (name: string, file: string | undefined) => (file ? (await soundFamilies.families([{ name, file }])).get(file) ?? null : null);
    /** The semitones a part's sound moves its keys by, known now (0 till it is: octavesMoved); a bass not known yet measured
     *  (another's measurement would move nothing). Not a kit's: its keys are its drums, not pitches. */
    const shiftFor = async (inst: Instrument, plugin: string, name: string, file: string | undefined, part?: string): Promise<{ sound: OctaveSound; semitones: number }> => {
        const sound = { key: await soundKeyOf(plugin, name, file), family: await familyOf(name, file) };
        if (isDrumInstrument(inst)) { return { sound, semitones: 0 }; }
        const known = await octaves.get(sound.key);
        if (known === undefined && file && sound.family === 'bass') {
            log(`octave: ${name} — measuring${part ? ` (${part})` : ''}`);
            measureOctave(sound.key, inst, file, name);
        }
        return { sound, semitones: 12 * octavesMoved(known, sound.family) };
    };
    /** A sound's octave known anew (measured, set): its parts in the host moved, the lenses told. */
    const octaveKnown = (key: string) => {
        const r = running;
        if (r) {
            for (const [part, s] of r.octaveSounds) {
                if (s.key !== key) { continue; }
                const semitones = 12 * octavesMoved(octaves.now(key), s.family);
                r.host.send({ cmd: 'shift', part, semitones });
                log(`host: ${part} — its keys moved ${semitones} semitones`);
            }
        }
        stemsChangedFor(running?.uri);   // (the stems rendered before moved the old way)
        lensChanged.fire();
    };
    /** A `sound "PLUGIN/SOUND"`: its saved sound's file, its key, what is known of its octave, the octaves its keys are moved
     *  by, and whether it is being measured. */
    const octaveOfSound = async (value: string) => {
        const { plugin, preset } = parseSound(value);
        if (!plugin || !preset) { return undefined; }
        const file = (await soundsOf(plugin)).find(s => s.name.toLowerCase() === preset.toLowerCase())?.file;
        const key = await soundKeyOf(plugin, preset, file);
        const known = await octaves.get(key);
        return { plugin, preset, file, key, known, moved: octavesMoved(known, await familyOf(preset, file)), measuring: measuring.has(key) };
    };
    // The octave of a part's sound set by hand (its lens; a measurement can be wrong), or measured again. The sound's, not the
    // score's: every part on that sound, in every score, moves by it.
    context.subscriptions.push(vscode.commands.registerCommand('suonatore.setOctave', async (lys?: vscode.Uri, part?: string) => {
        const uri = lys ?? activeLys();
        if (!uri) { void vscode.window.showWarningMessage('Suonatore: open a .lys first.'); return; }
        const headers = partHeaders((await vscode.workspace.openTextDocument(uri)).getText()).filter(h => h.sound);
        if (!part) {
            part = (await vscode.window.showQuickPick(headers.map(h => ({ label: h.part, description: h.sound!.value })), { title: 'Suonatore: the octave of which part\'s sound?' }))?.label;
            if (!part) { return; }
        }
        const sound = headers.find(h => h.part === part)?.sound;
        if (!sound) { void vscode.window.showWarningMessage(`Suonatore: ${part} has no sound "…" — its keys are Lily#'s sound font's.`); return; }
        const o = await octaveOfSound(sound.value);
        if (!o) { return; }
        const set = o.known?.how === 'set';
        const measured = set ? null : o.known?.octaves ?? null;
        const items = [2, 1, 0, -1, -2].map(n => ({
            label: octaveLabel(n),
            description: [n === 0 ? 'its keys as the score writes them' : `its keys moved ${octaveWords(n)}`,
                n === o.moved ? `· now${set ? ' (set)' : ''}` : '', n === measured && n !== 0 ? '· measured' : ''].filter(Boolean).join(' '),
            n,
        }));
        const again = { label: '$(sync) Measure Again', description: 'its keys struck unheard, what they sound measured', n: NaN };
        const choice = await vscode.window.showQuickPick([...items, ...(o.file ? [again] : [])], { title: `Suonatore: ${o.preset} — the octave it plays in (for this sound wherever it is used)` });
        if (!choice) { return; }
        if (Number.isNaN(choice.n)) {
            const inst = (instruments ?? remembered())?.find(i => i.name.toLowerCase() === o.plugin.toLowerCase());
            if (!inst || !o.file) { void vscode.window.showWarningMessage(`Suonatore: ${o.plugin} is not on this machine — nothing to measure.`); return; }
            measureOctave(o.key, inst, o.file, o.preset);
            lensChanged.fire();
            return;
        }
        await octaves.set(o.key, { octaves: choice.n, how: 'set' });
        octaveKnown(o.key);
    }));
    const warm = setTimeout(() => {
        void roots.then(presetPlugins).then(async plugins => {
            for (const plugin of plugins) { await soundFamilies.families(await soundsOf(plugin)); }
        }).catch(() => undefined);
    }, 10000);
    context.subscriptions.push({ dispose: () => clearTimeout(warm) });
    const pending = new Map<string, { lys: vscode.Uri; part: string; plugin: string; value: string; sound: SavedSound; at: number }>();
    let following = false;
    const follow = async () => {
        if (following) { return; }
        following = true;
        try {
            while (pending.size > 0) {
                const [key, p] = pending.entries().next().value!;
                pending.delete(key);
                // Each step's times, from the key (owner's report 2026-12-01: after a while untouched, the first key's sound late):
                // the host ready, the sound loaded (the host's own count of it), the sound's file read, the audition sent.
                const since = () => Date.now() - p.at;
                const r = await openHost(p.lys, new Map([[p.part, p.value]]));
                if (!r) { continue; }
                const hostReady = since();
                const inst = await instrumentNamed(r.host, p.plugin);
                if (!inst) { void vscode.window.showWarningMessage(`Suonatore: no VST3 instrument named "${p.plugin}" on this machine.`); continue; }
                if (pending.has(key)) { continue; }   // (pressed again meanwhile: that one)
                await inTurn(r, async () => {
                    const turn = since();
                    r.applied.set(p.part, p.value);
                    const { sound: octaveSound, semitones } = await shiftFor(inst, p.plugin, p.sound.name, p.sound.file, p.part);
                    r.octaveSounds.set(p.part, octaveSound);
                    const loaded = await r.host.ask({ cmd: 'assign', part: p.part, plugin: inst.path, uid: inst.uid, sound: p.value, preset: p.sound.file, show: false, shift: semitones }, 'loaded');
                    const loadedAt = since();
                    if (pending.has(key)) { return; }
                    // Heard in what suits it (owner's request 2026-12-01): a bass low, a distorted guitar's power chord, a
                    // clean one's chord… — its kind from what the sound says of itself (audition.ts), else from its name;
                    // a little after the load (the sound just loaded sounds its first note late — AFTER_LOAD_MS). Where: the
                    // song the host plays (a sound changed changes no note — no round trip to Lily# on the way to the sound).
                    let attributes = null;
                    try { attributes = soundOfState(presetComponent(await fs.promises.readFile(p.sound.file))).attributes; } catch { /* its name alone */ }
                    const read = since();
                    const kind = soundKind(p.sound.name, attributes, isDrumInstrument(inst));
                    r.host.send({ cmd: 'audition', part: p.part, notes: later(auditionNotes(kind, auditionKey(r.song, p.part)), AFTER_LOAD_MS), probe: probeVelocity(kind), steady: steadyKind(kind) });
                    log(`hear: ${p.part} — ${p.value}: host ${hostReady} ms, its turn ${turn} ms, loaded ${loadedAt} ms (the host's load ${String(loaded.ms)} ms: ${loadParts(loaded)}), `
                        + `file read ${read} ms, audition sent ${since()} ms (heard ${AFTER_LOAD_MS} ms after)`);
                }).catch(e => log(`host: ${e instanceof Error ? e.message : String(e)}`));
            }
        } finally {
            following = false;
        }
    };
    /** A sound given a part and heard (the step keys', the `sound "…"` completion's): the host told it now, before the text
     *  says it — its own song sync leaves the part to this — loaded, and heard in what suits it. */
    const hear = (lys: vscode.Uri, part: string, plugin: string, value: string, sound: SavedSound) => {
        if (running?.key === pathKey(lys.fsPath)) { running.applied.set(part, value); }
        pending.set(`${pathKey(lys.fsPath)}\n${part}`, { lys, part, plugin, value, sound, at: Date.now() });
        void follow();
    };
    // A part's General MIDI program (its midiInstrument, else its instrument's), as Lily# reads the text — the host's song when it
    // plays this .lys, else Lily#'s, kept for the document's version (a step at a time asks again and again); null: none, a
    // drum part, or Lily# could not read it.
    let programs: { key: string; version: number; song: Promise<LinkSong | undefined> } | undefined;
    const partProgram = async (lys: vscode.Uri, doc: vscode.TextDocument, part: string): Promise<number | null> => {
        const key = lys.toString();
        if (running?.key === pathKey(lys.fsPath)) { return running.song.Parts.find(p => p.Name === part)?.Program ?? null; }
        if (programs?.key !== key || programs.version !== doc.version) {
            programs = { key, version: doc.version, song: api.song(lys).catch(() => undefined) };
        }
        return (await programs.song)?.Parts.find(p => p.Name === part)?.Program ?? null;
    };
    api.setSoundStepper({
        step: async (lys, part, current, direction, semitone) => {
            const { plugin, preset } = parseSound(current);
            if (!plugin) { return { value: null, message: 'sound: write the instrument first, e.g. sound "HALion Sonic"' }; }
            // A drum part steps through drum kits, any other part through all but kits (owner's report 2026-12-02: Up gave a
            // treble part a kit) — as the completion offers them; a drum instrument's sounds all.
            const all = await soundsOf(plugin);
            const doc = vscode.workspace.textDocuments.find(d => d.uri.toString() === lys.toString()) ?? await vscode.workspace.openTextDocument(lys);
            const text = doc.getText();
            const header = partHeaders(text).find(h => h.part === part);
            const drumPart = header ? isDrumHeader(header.code) : false;
            const drumInstrument = (instruments ?? remembered())?.some(i => i.name.toLowerCase() === plugin.toLowerCase() && isDrumInstrument(i)) ?? false;
            const families = drumInstrument ? null : await soundFamilies.families(all);
            const notKits = families ? all.filter(s => families.get(s.file) !== 'drums') : all;
            let list = families ? (drumPart ? all.filter(s => families.get(s.file) === 'drums') : notKits) : all;
            if (list.length === 0) {
                return { value: null, message: all.length === 0 ? `sound: ${plugin} has no saved sounds yet — choose one in its window (Show ${plugin}, above the part)`
                    : `sound: ${plugin} has no saved ${drumPart ? 'drum kit' : 'sound but drum kits'} — choose one in its window (Show ${plugin}, above the part)` };
            }
            // Another part: the sounds of its own family, by its program (owner's request 2026-12-04: a bass part, bass sounds
            // alone) — with those that say nothing of themselves; all of them when the instrument has none of that family.
            let of = '', none = '';
            const program = families && !drumPart ? await partProgram(lys, doc, part) : null;
            if (program !== null) {
                const family = programFamily(program);
                const own = list.filter(s => families!.get(s.file) === family || families!.get(s.file) === null);
                if (own.some(s => families!.get(s.file) === family)) { list = own; of = ` ${FAMILY_WORDS[family]} sounds`; }
                else { none = ` (no ${FAMILY_WORDS[family]} sound among ${plugin}'s: all of them)`; }
            }
            const i = stepIndex(list.map(s => s.name), preset, direction, semitone);
            if (i === null) { return { value: null, message: `sound "${current}": already the ${direction > 0 ? 'first' : 'last'} of ${list.length}${of}${none}` }; }
            const value = soundValue(plugin, list[i].name);
            hear(lys, part, plugin, value, list[i]);
            return { value, message: `sound "${value}": ${i + 1} of ${list.length}${of}${none}` };
        },
    });
    context.subscriptions.push({ dispose: () => api.setSoundStepper(undefined) });

    // Lily#'s auditions in the part's instrument (Lily#'s owner's decision 2026-12-02): a note the caret lands on, typed or
    // stepped, sounds in its part's VST3 sound — only while the host is up for that .lys and the part has that very sound
    // given (the text's `sound`, as Lily# read it): the host is not started for an audition, and Lily#'s sound font plays
    // the rest at once. The host strikes the notes unheard first and plays them once the instrument answers (engine.cpp),
    // a drum part's softly (probeVelocity).
    const hostFor = (lys: vscode.Uri) => running?.key === pathKey(lys.fsPath) && running.host.alive ? running : undefined;
    api.setAuditioner?.({
        has: lys => hostFor(lys) !== undefined,
        audition: (lys, part, sound, notes) => {
            const r = hostFor(lys);
            if (!r || r.applied.get(part) !== sound || notes.length === 0) { return false; }
            const drums = isDrumPart(r.song.Parts.find(p => p.Name === part));
            r.host.send({ cmd: 'audition', part, notes: notes.map(n => [n.key, n.atMs, n.lengthMs]), probe: probeVelocity(drums ? 'drums' : 'single') });
            return true;
        },
        // The caret on the part's `sound "…"` (Lily#'s owner's request 2026-12-02): the sound heard in what suits it, as a step
        // to it is heard — loaded already, so at once (no AFTER_LOAD_MS).
        hearSound: (lys, part, sound) => {
            const r = hostFor(lys);
            if (!r || r.applied.get(part) !== sound) { return false; }
            void (async () => {
                const { plugin, preset } = parseSound(sound);
                const inst = (instruments ?? remembered())?.find(i => i.name.toLowerCase() === plugin.toLowerCase());
                const saved = preset ? (await soundsOf(plugin)).find(s => s.name.toLowerCase() === preset.toLowerCase()) : undefined;
                let attributes = null;
                if (saved) { try { attributes = soundOfState(presetComponent(await fs.promises.readFile(saved.file))).attributes; } catch { /* its name alone */ } }
                const kind = soundKind(preset || plugin, attributes, inst ? isDrumInstrument(inst) : false);
                r.host.send({ cmd: 'audition', part, notes: auditionNotes(kind, auditionKey(r.song, part)), probe: probeVelocity(kind), steady: steadyKind(kind) });
            })().catch(e => log(`host: ${e instanceof Error ? e.message : String(e)}`));
            return true;
        },
    });
    context.subscriptions.push({ dispose: () => api.setAuditioner?.(undefined) });

    // The preview's Play wakes the host (Lily#'s request 3, 2026-12-02 — owner's report: a VST3 sound turned on in the mixer
    // was not heard, the host not up and the preview on its sound font; host-design.md §4.8, the host is woken by Play and by
    // a sound chosen, not by an audition). Wanted where a part of the .lys says `sound` (the text alone, at once); started,
    // it is the preview's player once its sounds are loaded (startHost).
    api.setPlayerStarter?.({
        name: 'Suonatore',
        wants: lys => {
            if (lys.scheme !== 'file') { return false; }
            const open = vscode.workspace.textDocuments.find(d => d.uri.toString() === lys.toString());
            let text: string;
            try { text = open ? open.getText() : fs.readFileSync(lys.fsPath, 'utf8'); } catch { return false; }
            return partHeaders(text).some(h => h.sound !== null);
        },
        // (how many of its sounds are loaded, for the bar over Play — Lily#'s request 4)
        start: async (lys, progress) => { await startHost(lys, new Map(), progress); },
    });
    context.subscriptions.push({ dispose: () => api.setPlayerStarter?.(undefined) });

    // The sounds at hand inside a part header's `sound "…"` (owner's request 2026-12-01: Lily#'s `sound` item writes the
    // quotes and opens the popup there): each instrument the host found the last time (else each with a folder of sounds),
    // and its saved sounds — no host started (soundCompletion.ts).
    context.subscriptions.push(vscode.languages.registerCompletionItemProvider({ language: 'lilysharp' }, {
        provideCompletionItems: async (doc, position) => {
            const text = doc.getText();
            const offset = doc.offsetAt(position);
            // A part header's `sound`, or an expression map's target (owner's request 2026-12-02: `expression |` offers the
            // same names — a map is for an instrument, "PLUGIN", or one of its sounds, "PLUGIN/SOUND").
            const soundAt = soundValueAt(text, offset);
            const header = soundAt ? partHeaders(text).find(h => h.open < offset && offset <= h.close) : undefined;
            const expressionAt = header ? null : soundValueAt(text, offset, 'expression');
            const at = header ? soundAt : expressionAt;
            if (!at) { return undefined; }
            const list = instruments ?? remembered();
            const known: KnownInstrument[] = (list ? list.map(i => ({ name: i.name, drum: isDrumInstrument(i) }))
                : (await presetPlugins(await roots)).map(name => ({ name, drum: false }))).filter(i => isOffered(i.name));
            const saved = new Map<string, SavedSound[]>();
            await Promise.all(known.map(async i => { saved.set(i.name.toLowerCase(), await soundsOf(i.name)); }));
            const drumPart = header ? isDrumHeader(header.code) : null;
            // Each sound's family (the warm look-over has read them): the kits, and another part's own family's sounds — as its
            // step keys go through (owner's request 2026-12-04).
            const drumFiles = new Set<string>();
            const of = new Map<string, SoundFamily | null>();
            if (drumPart !== null) {
                for (const i of known.filter(k => !k.drum)) {
                    for (const [f, family] of await soundFamilies.families(saved.get(i.name.toLowerCase()) ?? [])) {
                        of.set(f, family);
                        if (family === 'drums') { drumFiles.add(f); }
                    }
                }
            }
            const program = header && drumPart === false ? await partProgram(doc.uri, doc, header.part) : null;
            const choices = soundChoices(known, saved, drumPart, drumFiles, program !== null ? { want: programFamily(program), of } : undefined);
            const inserting = new vscode.Range(doc.positionAt(at.start), position);
            const replacing = new vscode.Range(doc.positionAt(at.start), at.close !== null ? doc.positionAt(at.close) : position);
            const items = choices.map((c, i) => {
                const item = new vscode.CompletionItem(c.value, c.instrument ? vscode.CompletionItemKind.Module : vscode.CompletionItemKind.Value);
                item.detail = c.detail;
                item.range = { inserting, replacing };
                // (after `sound ` with no quote yet: written with its quotes, matched on the name typed so far; in a quote left
                // open, its closing quote added — Lily#'s request 14, 2026-12-03. An instrument alone leaves the caret before
                // that quote, for its `/` and a sound to follow, as in a closed quote)
                if (!at.quoted || at.close === null) {
                    const value = at.quoted ? c.value : JSON.stringify(c.value).slice(0, -1);
                    item.insertText = c.instrument ? new vscode.SnippetString().appendText(value).appendTabstop(0).appendText('"') : `${value}"`;
                    item.filterText = c.value;
                }
                item.sortText = String(i).padStart(5, '0');
                // A sound chosen is heard (owner's request 2026-12-01), as a step key's is; an instrument alone has none yet.
                if (!c.instrument && header) { item.command = { title: 'Hear it', command: 'suonatore._hearSound', arguments: [doc.uri, header.part, c.value] }; }
                return item;
            });
            // Last: the page of free instruments (owner's decision 2026-12-01) — it writes nothing, and opens the page.
            const more = new vscode.CompletionItem(`${FREE_INSTRUMENTS_LABEL}…`, vscode.CompletionItemKind.Reference);
            more.detail = 'free VST3 instruments to start with (opens a page in your browser)';
            more.range = { inserting, replacing };
            more.insertText = doc.getText(replacing);
            more.filterText = doc.getText(inserting);   // (shown whatever is typed so far)
            more.sortText = '99999';
            more.command = { title: FREE_INSTRUMENTS_LABEL, command: 'suonatore.getFreeInstrument' };
            items.push(more);
            return items;
        },
    // (a space too: `sound ` typed opens the list at once — owner's request 2026-12-04; elsewhere soundValueAt is null and
    // nothing is offered)
    }, '"', '/', ' '),
    vscode.commands.registerCommand('suonatore.getFreeInstrument', () => vscode.env.openExternal(vscode.Uri.parse(FREE_INSTRUMENTS_PAGE))),
    vscode.commands.registerCommand('suonatore._hearSound', async (lys: vscode.Uri, part: string, value: string) => {
        const { plugin, preset } = parseSound(value);
        const sound = (await soundsOf(plugin)).find(s => s.name.toLowerCase() === preset.toLowerCase());
        if (sound) { hear(lys, part, plugin, soundValue(plugin, sound.name), sound); }
    }));

    // The lenses above a part: with a `sound`, its instrument's window and Save Sound (the host started if it is not);
    // without one, a VST instrument for it.
    context.subscriptions.push(vscode.languages.registerCodeLensProvider({ language: 'lilysharp' }, {
        onDidChangeCodeLenses: lensChanged.event,
        provideCodeLenses: async doc => {
            const lenses: vscode.CodeLens[] = [];
            // A score not saved yet (Lily#'s request 17, 2026-12-03 — the first song, New Score's Blank, Compose with AI… open
            // `untitled:`): the same lenses, each saving it first — the host and `<score>.suonatore` need its file.
            if (doc.uri.scheme === 'untitled') {
                for (const h of partHeaders(doc.getText())) {
                    const range = doc.lineAt(doc.positionAt(h.start).line).range;
                    const save = (title: string, then: 'choose' | 'show') =>
                        lenses.push(new vscode.CodeLens(range, { title, command: 'suonatore._saveFirst', arguments: [doc.uri, then, h.part] }));
                    if (h.sound) {
                        save(`$(window) Show ${parseSound(h.sound.value).plugin}`, 'show');
                        save('$(arrow-swap) Change…', 'choose');
                    } else {
                        save('$(add) VST Instrument…', 'choose');
                    }
                }
                return lenses;
            }
            if (doc.uri.scheme !== 'file') { return []; }
            const here = running?.key === pathKey(doc.uri.fsPath);
            for (const h of partHeaders(doc.getText())) {
                const range = doc.lineAt(doc.positionAt(h.start).line).range;
                if (h.sound) {
                    const { plugin } = parseSound(h.sound.value);
                    lenses.push(new vscode.CodeLens(range, { title: `$(window) Show ${plugin}`, command: 'suonatore.showInstrument', arguments: [doc.uri, h.part] }));
                    // (another instrument, or Lily#'s sound font — the line gone: owner's report 2026-12-01, a part once on HALion
                    // Sonic could be given no other but by deleting its line by hand)
                    lenses.push(new vscode.CodeLens(range, { title: '$(arrow-swap) Change…', command: 'suonatore.chooseInstrument', arguments: [h.part, undefined, true, doc.uri] }));
                    // (an instrument whose state names its sound names it as its window closes: no lens — Save the Part's
                    // Sound As… in the palette keeps a changed sound under a name of its own)
                    if (here && readable.get(plugin.toLowerCase()) !== true) { lenses.push(new vscode.CodeLens(range, { title: '$(save) Save Sound…', command: 'suonatore.saveSound', arguments: [doc.uri, h.part] })); }
                    // Its octave, where its keys are moved or it was set by hand (owner's decision 2026-12-13: shown, and mended
                    // from here when it was measured wrong); being measured, said so.
                    const o = await octaveOfSound(h.sound.value);
                    if (o?.measuring) {
                        lenses.push(new vscode.CodeLens(range, { title: '$(sync~spin) Octave: measuring…', command: 'suonatore.setOctave', arguments: [doc.uri, h.part] }));
                    } else if (o && (o.moved !== 0 || o.known?.how === 'set')) {
                        lenses.push(new vscode.CodeLens(range, { title: `$(arrow-both) ${octaveLabel(o.moved)} (${o.known?.how === 'set' ? 'set' : 'measured'})`, command: 'suonatore.setOctave', arguments: [doc.uri, h.part] }));
                    } else if (o?.known?.octaves) {
                        // (measured off, and left as its maker made it: an organ's 16', a synth's sub-oscillator — said, a click moves it)
                        lenses.push(new vscode.CodeLens(range, { title: `$(arrow-both) Sounds ${octaveOff(o.known.octaves)} (not moved)`, command: 'suonatore.setOctave', arguments: [doc.uri, h.part] }));
                    }
                } else {
                    // (always: the host is started by the choice — shown only while it played, the lens was gone after a
                    // reload, and with it the way in: owner's report 2026-12-01)
                    lenses.push(new vscode.CodeLens(range, { title: '$(add) VST Instrument…', command: 'suonatore.chooseInstrument', arguments: [h.part, undefined, true, doc.uri] }));
                }
            }
            return lenses;
        },
    }));

    context.subscriptions.push(
        { dispose: closeHost },
        // The song changed: its map and its parts to the host (the notes go to its plugins as to a DAW's), and the sounds.
        api.onDidChangeSong(uri => {
            const r = running;
            if (!r || uri.scheme !== 'file' || pathKey(uri.fsPath) !== r.key) { return; }
            const score = r.score;
            void api.song(uri, scoreOption(score)).then(async song => {
                if (song.Error || running !== r || r.score !== score) { return; }
                // No `sound` left (Lily#'s request 11, 2026-12-03): no longer the preview's player — the preview plays it all.
                if (!song.Parts.some(p => p.Sound)) {
                    log('host: no part has a sound now — the preview plays it');
                    closeHost();
                    return;
                }
                const message = await hostSong(uri, score, song);
                if (running !== r || r.score !== score) { return; }
                r.song = song;
                r.host.send({ cmd: 'song', ...message });
                return applySounds(r, song);
            }).catch(e => log(`host: ${e instanceof Error ? e.message : String(e)}`));
        }),
        // The preview's mixer changed (Lily#'s request 1, 2026-12-02): the tracks' switches and strips anew, playing or not.
        ...(api.onDidChangeHeard ? [api.onDidChangeHeard(uri => {
            const r = running;
            if (!r || uri.scheme !== 'file' || pathKey(uri.fsPath) !== r.key) { return; }
            const score = r.score;
            // (and the recording: its bars, its WAV — told changed here too)
            void hostSong(uri, score, r.song).then(message => { if (running === r && r.score === score) { r.host.send({ cmd: 'song', ...message }); } })
                .catch(e => log(`host: ${e instanceof Error ? e.message : String(e)}`));
        })] : []),
        // Another score shown in the preview (Lily#'s request 6, 2026-12-02): the host opened again on it — its tracks told the
        // score (their Suonatore says hello anew: the parts and the voices of that score, sung in its words), its sounds given.
        ...(api.onDidChangeShownScore ? [api.onDidChangeShownScore(uri => {
            const r = running;
            if (!r || uri.scheme !== 'file' || pathKey(uri.fsPath) !== r.key) { return; }
            const score = shownScore(uri);
            if (score === r.score) { return; }
            r.score = score;
            void api.song(uri, scoreOption(score)).then(async song => {
                if (running !== r || r.score !== score) { return; }
                if (song.Error) { log(`host: the score ${score ?? '(the first)'} has errors — ${song.Error}`); return; }
                const message = await hostSong(uri, score, song);
                if (running !== r || r.score !== score) { return; }
                r.song = song;
                await r.host.ask({ cmd: 'open', lys: uri.fsPath, score, rig: rigFolder(uri.fsPath), ...message }, 'opened');
                log(`host: the score ${score ?? '(the first)'}`);
                await applySounds(r, song);
            }).catch(e => log(`host: ${e instanceof Error ? e.message : String(e)}`));
        })] : []),
        // A lens of a score not saved yet: saved (VS Code's Save As), then what was pressed, on its file.
        vscode.commands.registerCommand('suonatore._saveFirst', async (untitled: vscode.Uri, then: 'choose' | 'show', part: string) => {
            void vscode.window.showInformationMessage('Suonatore: save the score first — VST instruments play a score from its file.');
            const saved = await vscode.workspace.save(untitled);
            if (!saved || saved.scheme !== 'file') { return; }
            return then === 'show' ? vscode.commands.executeCommand('suonatore.showInstrument', saved, part)
                : vscode.commands.executeCommand('suonatore.chooseInstrument', part, undefined, true, saved);
        }),
        vscode.commands.registerCommand('suonatore.playWithInstruments', async () => {
            const uri = activeLys();
            if (!uri) { void vscode.window.showWarningMessage('Suonatore: open a .lys first.'); return; }
            if (await openHost(uri)) {
                vscode.window.setStatusBarMessage(`$(play) Suonatore: the preview's Play plays ${path.basename(uri.fsPath)} through its instruments`, 5000);
            }
        }),
        // An instrument for a part: written into its header (`sound "PLUGIN"`), loaded, its window opened. (A test names
        // the part and the instrument, and keeps the window shut.)
        vscode.commands.registerCommand('suonatore.chooseInstrument', async (part?: string, named?: string, show = true, lys?: vscode.Uri) => {
            const uri = lys ?? activeLys();
            if (!uri) { void vscode.window.showWarningMessage('Suonatore: open a .lys first.'); return; }
            const r = await openHost(uri);
            if (!r) { return; }
            if (!part) {
                const song = await api.song(uri);
                part = (await vscode.window.showQuickPick(song.Parts.map(p => ({ label: p.Name, description: p.Sound ?? (p.Muted ? 'muted' : undefined) })), { title: 'Suonatore: an instrument for which part?' }))?.label;
                if (!part) { return; }
            }
            const list = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Suonatore: looking for VST3 instruments…' }, () => scan(r.host));
            const doc = await vscode.workspace.openTextDocument(uri);
            const text = doc.getText();
            const header = partHeaders(text).find(h => h.part === part);
            const now = header?.sound?.value ?? null;
            const nowPlugin = now ? parseSound(now).plugin.toLowerCase() : null;
            // (a drum part: the drum instruments first; another: none of them — they sound a kit's keys alone. Its header
            // says so too, as the completion reads it: a part with no notes yet is on no channel of its own — owner's report
            // 2026-12-01, `part kit { clef percussion }` offered no drum instrument)
            const drumPart = isDrumPart((await api.song(uri)).Parts.find(x => x.Name === part))
                || (header !== undefined && isDrumHeader(header.code));
            const choices = [
                { label: 'Lily#\'s sound font', description: nowPlugin === null ? 'now · no instrument' : 'no instrument — takes the sound line away', i: undefined as Instrument | undefined },
                ...instrumentsFor(list, drumPart).map(i => ({
                    label: i.name,
                    description: i.name.toLowerCase() === nowPlugin ? `now: ${now}` : `${i.vendor}${isDrumInstrument(i) ? ' · drums' : ''}`,
                    i,
                })),
            ];
            const choice = named !== undefined ? choices.find(c => c.i?.name === named || (named === '' && !c.i))
                : await vscode.window.showQuickPick(choices, { title: `Suonatore: ${part} plays through…` });
            if (!choice) { return; }
            // The instrument it has already: its sound kept, its window opened.
            if (choice.i && choice.i.name.toLowerCase() === nowPlugin) {
                if (show) { const p = part; await inTurn(r, async () => { r.host.send({ cmd: 'edit', part: p }); }); }
                return;
            }
            if (!choice.i && nowPlugin === null) { return; }
            const value = choice.i ? choice.i.name : null;
            const p = part;
            return inTurn(r, async () => {
                r.applied.set(p, value);
                r.octaveSounds.delete(p);   // (an instrument with no sound of its own yet: its keys not moved)
                const loaded = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Suonatore: loading ${choice.label}…` },
                    () => r.host.ask({ cmd: 'assign', part: p, plugin: choice.i?.path ?? null, uid: choice.i?.uid ?? null, sound: value ?? '', show }, 'loaded'));
                log(`host: ${p} — ${choice.label} (${String(loaded.ms)} ms)`);
                await writeSound(uri, p, value);
                if (choice.i) { await probe(r, p, choice.i.name); }
                return loaded;
            }).catch(e => { void vscode.window.showErrorMessage(`Suonatore: ${choice.label} could not be loaded — ${e instanceof Error ? e.message : String(e)}`); });
        }),
        vscode.commands.registerCommand('suonatore.showInstrument', async (lys?: vscode.Uri, part?: string) => {
            const uri = lys ?? activeLys();
            if (!uri) { return; }
            const r = await openHost(uri);
            if (!r) { return; }
            if (!part) {
                const song = await api.song(uri);
                part = await vscode.window.showQuickPick(song.Parts.filter(p => p.Sound).map(p => p.Name), { title: 'Suonatore: show which part\'s instrument?' });
                if (!part) { return; }
            }
            const p = part;
            await inTurn(r, async () => { r.host.send({ cmd: 'edit', part: p }); });
        }),
        // Every sound of an instrument kept, going down the list in its window (owner's request 2026-12-01: a sound tried
        // once in the window is at hand in the text after; to have them all without a click each). The owner opens the
        // list's first sound (a click on it, Enter); the host then sends Down and Enter, waits for the next sound, and each
        // is kept as a heard one — until a sound is not followed by another (the list's end) or the owner stops it.
        vscode.commands.registerCommand('suonatore.keepAllSounds', async (lys?: vscode.Uri, part?: string) => {
            const uri = lys ?? activeLys();
            if (!uri) { void vscode.window.showWarningMessage('Suonatore: open a .lys first.'); return; }
            const r = await openHost(uri);
            if (!r) { return; }
            if (!part) {
                // By its instrument (owner's decision 2026-12-01: the sounds are the instrument's, whichever part lends it): the
                // book's instruments, each by the first part that plays it; one alone, no question.
                const byInstrument = new Map<string, string>();
                for (const x of (await api.song(uri)).Parts) {
                    const plugin = x.Sound ? parseSound(x.Sound).plugin : '';
                    if (plugin && !byInstrument.has(plugin)) { byInstrument.set(plugin, x.Name); }
                }
                if (byInstrument.size === 0) {
                    void vscode.window.showWarningMessage('Suonatore: no part of this book has an instrument — write sound "HALion Sonic" in a part\'s header first.');
                    return;
                }
                const plugin = byInstrument.size === 1 ? [...byInstrument.keys()][0]
                    : await vscode.window.showQuickPick([...byInstrument.keys()], { title: 'Suonatore: keep every sound of which instrument?' });
                if (!plugin) { return; }
                part = byInstrument.get(plugin)!;
            }
            const p = part;
            const plugin = parseSound(r.applied.get(p) ?? '').plugin;
            await inTurn(r, async () => { r.host.send({ cmd: 'edit', part: p }); });
            let kept = 0, known = 0, last = '', ended = 'cancelled';
            await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, cancellable: true, title: `Suonatore: every sound of ${plugin || p}` }, async (progress, cancel) => {
                // The start is the owner's click on the list (owner's request 2026-12-02: the start made steady). Only a click on a
                // row gives Groove Agent SE's list the keyboard — after its title bar, Alt+Tab, the taskbar or VS Code's Start the
                // typed keys moved nothing — so that click itself starts the scan (the host's scanArm: its own mouse hook, the clicks
                // rested, the window in front), and again after another window came in front.
                const armed = async (message: string): Promise<boolean> => {
                    progress.report({ message });
                    r.host.send({ cmd: 'scanArm', part: p, on: true });
                    const got = await Promise.race([
                        r.host.wait('scanArmed', 30 * 60_000).then(() => true, () => false),
                        new Promise<boolean>(resolve => cancel.onCancellationRequested(() => resolve(false))),
                    ]);
                    if (!got) { r.host.send({ cmd: 'scanArm', part: p, on: false }); }
                    return got;
                };
                const row = `the selected row of ${plugin || p}'s list`;
                if (!await armed(`double-click the first sound of ${plugin || p}'s list: the scan starts by itself a moment later. Then leave the keyboard and the window to it.`)) { return; }
                let previous: string | null = null, repeats = 0, down = false;
                while (!cancel.isCancellationRequested) {
                    // (the first step Enter alone: the row clicked loaded — a single click had only chosen it)
                    if (down) { progress.report({ message: `${kept} kept, ${known} kept before — ${last || '…'}` }); }
                    // (5 s for the next sound's state: a kit's took about 0.1 to 1.2 s; the list's end waits REPEATS_AT_END of them)
                    const step = await r.host.ask({ cmd: 'scanStep', part: p, ms: 5000, down }, 'scanStepped', 15_000);
                    // (where the keys went, for the log: the first steps' and any that loaded nothing — owner's report 2026-12-02)
                    if (step.keysTo && (kept + known <= 1 || !step.changed)) { log(`host: every sound — keys to ${JSON.stringify(step.keysTo)}`); }
                    // The keys are typed (owner's report 2026-12-02: Groove Agent SE took no posted Enter), so they go to the window in
                    // front: with another there, none is sent — the scan waits for the click on the list again.
                    if (step.notInFront) {
                        if (!await armed(`${kept} kept — another window came in front. To go on, click ${row} (the sound loaded now).`)) { break; }
                        continue;
                    }
                    if (!down) {
                        // The first sound: the row's, loaded by the Enter — or there already (its state then the same).
                        down = true;
                        const now = step.changed ? step : await r.host.ask({ cmd: 'scanReady', part: p }, 'scanReady');
                        if (!step.changed && !now.ready) { continue; }
                        try { previous = soundNameOfState(await fs.promises.readFile(String(now.state))); } catch { /* unread */ }
                        const { kept: firstKept } = await keepHeard(r, p, String(now.state));
                        if (firstKept) { kept++; } else { known++; }
                        last = previous ?? last;
                        continue;
                    }
                    // No new state: one more of the same, as a name again is (owner's report 2026-12-02: two Groove Agent SE rows of one
                    // kit, No Worlds, loaded the very same state, and the scan ended there).
                    if (!step.changed) {
                        if (++repeats < REPEATS_AT_END) { continue; }
                        ended = kept + known <= 1
                            ? `${plugin || p} did not move to the next sound with the keyboard (Down, then Enter, sent to where you clicked)`
                            : `the list's end (no next sound, ${REPEATS_AT_END} times)`;
                        break;
                    }
                    // The list's end: Down moves nowhere, and Enter loads the same sound again — its state is new all the same
                    // (HALion gives it new ids), its name is not (owner's report 2026-12-01: at the bottom, Enter on and on). Said only
                    // after REPEATS_AT_END of them in a row: rows next to each other may carry one name — Groove Agent SE's state names
                    // the kit, and two presets of one kit ended the scan a fifth of the way down (owner's report 2026-12-02).
                    let name: string | null = null;
                    try { name = soundNameOfState(await fs.promises.readFile(String(step.state))); } catch { /* gone */ }
                    if (name !== null && name === previous) {
                        if (++repeats < REPEATS_AT_END) { continue; }
                        // (at the first steps, not the end: the keys moved nothing that loads — owner's report 2026-12-02, Groove Agent SE)
                        ended = kept + known <= 1
                            ? `${plugin || p} loaded no next sound with the keyboard (Down, then Enter): ${name} still`
                            : `the list's end (${name} again)`;
                        break;
                    }
                    repeats = 0;
                    previous = name;
                    const { kept: now } = await keepHeard(r, p, String(step.state));
                    if (now) { kept++; } else { known++; }
                    last = name ?? last;
                }
            }).then(undefined, e => { ended = e instanceof Error ? e.message : String(e); });
            if (plugin) { forgetSounds(plugin); }
            log(`host: every sound of ${plugin || p} — ${kept} kept, ${known} kept before, the last ${last || '(none)'}; ended: ${ended}`);
            const said = `Suonatore: ${kept} sound(s) of ${plugin || p} kept${known ? ` (${known} kept before)` : ''} — ${ended}.`;
            // (the guide one click away: what to click, what to leave alone, where the sounds go — owner's request 2026-12-02)
            const guide = 'How It Works';
            const shown = kept + known <= 1 && ended !== 'cancelled' ? vscode.window.showWarningMessage(said, guide) : vscode.window.showInformationMessage(said, guide);
            void shown.then(choice => { if (choice) { void vscode.env.openExternal(vscode.Uri.parse(KEEP_EVERY_SOUND_PAGE)); } });
        }),
        // The part's instrument as it now is, as a sound of its own: a .vstpreset in Documents\VST3 Presets (Cubase and
        // REAPER list it too), and the header says it.
        // (from the palette — Save the Part's Sound As…: which part asked; a sound changed in its window kept under a name
        // of its own, for every song)
        vscode.commands.registerCommand('suonatore.saveSound', async (lys?: vscode.Uri, part?: string, named?: string) => {
            const uri = lys ?? activeLys();
            if (!uri) { void vscode.window.showWarningMessage('Suonatore: open a .lys first.'); return; }
            const doc = await vscode.workspace.openTextDocument(uri);
            if (!part) {
                const withSound = partHeaders(doc.getText()).filter(h => h.sound);
                if (withSound.length === 0) { void vscode.window.showWarningMessage('Suonatore: no part here has a sound "PLUGIN/SOUND" yet.'); return; }
                part = withSound.length === 1 ? withSound[0].part
                    : (await vscode.window.showQuickPick(withSound.map(h => ({ label: h.part, description: h.sound!.value })), { title: 'Suonatore: save which part\'s sound?' }))?.label;
                if (!part) { return; }
            }
            const r = await openHost(uri);
            if (!r) { return; }
            const current = partHeaders(doc.getText()).find(h => h.part === part)?.sound?.value ?? '';
            const { plugin, preset } = parseSound(current);
            const name = named ?? (await vscode.window.showInputBox({ title: `Suonatore: save ${part}'s ${plugin || 'instrument'} sound as…`, value: preset, prompt: 'Its name: it goes to Documents\\VST3 Presets, where Cubase and REAPER find it too' }))?.trim();
            if (!name) { return; }
            const p = part;
            return inTurn(r, async () => {
                const saved = await r.host.ask({ cmd: 'savePreset', part: p, name }, 'presetSaved');
                forgetSounds(parseSound(String(saved.sound)).plugin);
                r.applied.set(p, String(saved.sound));
                await writeSound(uri, p, String(saved.sound));
                vscode.window.setStatusBarMessage(`$(save) Suonatore: ${String(saved.sound)} saved`, 4000);
                return saved;
            }).catch(e => { void vscode.window.showErrorMessage(`Suonatore: the sound was not saved — ${e instanceof Error ? e.message : String(e)}`); });
        }),
        vscode.commands.registerCommand('suonatore.closeInstruments', closeHost),
        // What a test reads: the host's state; and a command to it, answered by `event`.
        vscode.commands.registerCommand('suonatore._host', () => running ? { lys: running.uri.fsPath, alive: running.host.alive, applied: Object.fromEntries(running.applied), readable: Object.fromEntries(readable) } : null),
        vscode.commands.registerCommand('suonatore._hostAsk', (command: Record<string, unknown>, event?: string) =>
            !running ? null : event ? running.host.ask(command, event) : (running.host.send(command), true)),
    );
}
