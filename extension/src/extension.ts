// Suonatore in VS Code: the session the DAW's plugins reach (docs/DESIGN.md §2), with the songs from
// Lily#'s exports (Lily# docs/daw-link-design.md §4) and the status bar saying how many tracks listen.

import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { AutoTempo } from './autoTempo.ts';
import { BRIDGE, DEFAULT_PORT, barsBeats, bridgeFile, documentsFolders, installBridge, playMessages, press, setTime } from './cubaseBridge.ts';
import { capture } from './capture.ts';
import { MidiOut } from './midiOut.ts';
import { CUBASE, DAWS, REAPER, dawOfHost, findDaws, inOffer, reaperLoopScript, reaperPauseScript, reaperPlayScript, reaperStopScript, runInReaper, type Daw, type Found } from './daws.ts';
import { Leader, TransportLog } from './follow.ts';
import { isVoice, pathKey, type Transport } from './hub.ts';
import { LINK_VERSION, type LinkHeard, type LinkAudio, type LinkSong } from './lily.ts';
import { showGuide } from './guidePanel.ts';
import { setUpInstruments, type Auditioner, type Progress, type StemRenderer } from './instruments.ts';
import { installPlugin } from './plugin.ts';
import { Session } from './server.ts';
import { TempoWarning, barAt, tempoDifference } from './tempoCheck.ts';
import { registeredPrograms } from './dawRegistry.ts';

interface LilySharpLink {
    linkVersion: number;
    song(lys: vscode.Uri, options?: { score?: string }): Promise<LinkSong>;
    onDidChangeSong: vscode.Event<vscode.Uri>;
    /** What the preview's mixer hears (Lily# docs/daw-link-design.md §4.1; undefined: no preview of it open) and when that
     *  changes — for Suonatore's own player, which has no mixer of its own (2026-12-02; absent in a Lily# before it). */
    heard?(lys: vscode.Uri, options?: { score?: string }): Promise<LinkHeard | undefined>;
    onDidChangeHeard?: vscode.Event<vscode.Uri>;
    /** A score's recording as the preview plays it — its bars, its WAV (undefined: on the score's tempo); told changed by
     *  onDidChangeHeard (2026-12-03, Lily#'s request 11; absent in a Lily# before it). */
    audio?(lys: vscode.Uri, options?: { score?: string }): Promise<LinkAudio | undefined>;
    /** The score the preview shows ('' the first, undefined no preview), and when another is chosen (2026-12-02; absent in a Lily# before it). */
    shownScore?(lys: vscode.Uri): string | undefined;
    onDidChangeShownScore?: vscode.Event<vscode.Uri>;
    /** The preview lights the notes where the DAW plays (Lily# docs/daw-link-design.md §6). */
    follow(lys: vscode.Uri, at: Transport | null): void;
    /** The sound font the preview plays: the plugins play the parts through it. */
    soundFont(): string | undefined;
    /** The preview's Play plays the DAW (owner's request 2026-11-29): a player set for a .lys while a DAW plays it. */
    setDawPlayer(lys: vscode.Uri, player: { name: string; followsPreviewMixer?: boolean; play(q: number, to?: number | null, repeat?: boolean): void; loop?(q: number, to: number | null, repeat: boolean): void; pause?(): void; stop(): void;
        capture?(wav: string, progress: (text: string, fraction: number) => void, cancel: AbortSignal): Promise<void> } | undefined): void;
    /** The stems (Lily# docs/stems-api-design.md): the voices as audio for the voices' tracks. */
    renderStems(lys: vscode.Uri, options?: { score?: string; withoutAudio?: boolean; voicesOnly?: boolean }): Promise<{ stems: { kind: string; name: string; file: string; at: number }[]; notes: string[] }>;
    onDidChangeStems: vscode.Event<vscode.Uri>;
    /** What steps a part's `sound "PLUGIN/SOUND"` (owner's request 2026-12-01). */
    setSoundStepper(stepper: { step(lys: vscode.Uri, part: string, current: string, direction: 1 | -1, semitone: boolean): Promise<{ value: string | null; message: string }> } | undefined): void;
    /** What sounds the auditions in the part's `sound` (2026-12-02; absent in a Lily# before it). */
    setAuditioner?(auditioner: Auditioner | undefined): void;
    /** What the preview's Play wakes (2026-12-02; absent in a Lily# before it). */
    setPlayerStarter?(starter: { name: string; wants(lys: vscode.Uri): boolean; start(lys: vscode.Uri, progress?: Progress): Promise<void> } | undefined): void;
    /** What renders the parts' stems in their VST3 sounds (2026-12-13; absent in a Lily# before it). */
    setStemRenderer?(renderer: StemRenderer | undefined): void;
}

let session: Session | undefined;

export async function activate(context: vscode.ExtensionContext): Promise<void> {
    const out = vscode.window.createOutputChannel('Suonatore');
    context.subscriptions.push(out);
    // (each line with its time, to the ms: put beside Lily#'s log when a report comes — Lily#'s request 9, 2026-12-02)
    const log = (s: string) => {
        const d = new Date();
        const two = (n: number) => String(n).padStart(2, '0');
        out.appendLine(`${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}.${String(d.getMilliseconds()).padStart(3, '0')} ${s}`);
    };

    // (the steps' Markdown files an earlier build wrote for a preview: the steps have a panel now, and write none)
    for (const daw of ['cubase', 'reaper']) {
        void vscode.workspace.fs.delete(vscode.Uri.joinPath(context.globalStorageUri, daw, ` steps.md`)).then(undefined, () => undefined);
    }

    // The plugin the package carries, into the user's VST3 folder (a build of the repository carries none).
    const plugin = installPlugin(path.join(context.extensionPath, 'plugin', 'Suonatore.vst3'));
    if (plugin.state === 'installed') {
        log(`the plugin is installed: ${plugin.at}`);
        void vscode.window.showInformationMessage('Suonatore: the plugin is installed. A DAW that was open finds it when it scans its plugins again (or next time it starts).');
    } else if (plugin.state === 'busy') {
        log(`the plugin could not be replaced (${plugin.error}): ${plugin.at}`);
        void vscode.window.showWarningMessage('Suonatore: a DAW holds the old plugin. Close the DAW, then reload this window to put the new one in.');
    }

    const lily = vscode.extensions.getExtension<LilySharpLink>('yotsuda.lilysharp');
    const api = lily && (lily.isActive ? lily.exports : await lily.activate());
    if (!api || api.linkVersion !== LINK_VERSION) {
        const found = api ? `linkVersion ${String(api.linkVersion)}` : 'no Lily# extension';
        log(`Suonatore needs Lily# with linkVersion ${LINK_VERSION} (found ${found})`);
        void vscode.window.showWarningMessage(`Suonatore needs a Lily# that gives the song to a DAW (linkVersion ${LINK_VERSION}); found ${found}.`);
        return;
    }

    // The last song of each file and score, for the tempo check.
    const songs = new Map<string, LinkSong>();
    // The score's tempo map into REAPER by itself (autoTempo.ts), set below; a file's path as it was spelt.
    let autoTempo: AutoTempo<LinkSong> | undefined;
    const paths = new Map<string, string>();
    session = await Session.open({
        songs: {
            song: async (path, score) => {
                const song = await api.song(vscode.Uri.file(path), score ? { score } : undefined);
                if (!song.Error) {
                    songs.set(`${pathKey(path)}\n${score ?? ''}`, song);
                    if (!score) { paths.set(pathKey(path), path); autoTempo?.seen(pathKey(path), song); }
                }
                return song;
            },
        },
        log,
    });
    log(`listening on 127.0.0.1:${session.port}; the session's file: ${session.file}`);

    // The plugins play the parts through the preview's sound font: told on hello, and again when it changes.
    // They read .sf2 and .sf3 (TinySoundFont): a preview on another kind (the OS's gm.dls) gives them the Lily#
    // Sound Font extension's font when it is installed, else none — said once.
    let toldNoFont = false;
    session.hub.soundFont = () => {
        const preview = api.soundFont();
        if (preview && /\.sf[23]$/i.test(preview)) { return preview; }
        const own = vscode.extensions.getExtension('yotsuda.lilysharp-soundfont');
        const packaged = own ? fs.readdirSync(path.join(own.extensionPath, 'soundfont'), { withFileTypes: true })
            .filter(e => e.isFile() && /\.sf[23]$/i.test(e.name)).map(e => path.join(own.extensionPath, 'soundfont', e.name))[0] : undefined;
        if (packaged) { return packaged; }
        if (!toldNoFont) {
            toldNoFont = true;
            log(`no sound font the plugin reads: the preview plays ${preview ?? 'none'}`);
            void vscode.window.showWarningMessage(`Suonatore plays the parts through an .sf2 or .sf3 sound font; the preview plays ${preview ? path.basename(preview) : 'none'}. Install the Lily# Sound Font extension, or choose an .sf2 / .sf3 (Lily#: Choose Sound Font). Meanwhile the DAW gets the notes as MIDI only.`);
        }
        return undefined;
    };
    context.subscriptions.push(vscode.workspace.onDidChangeConfiguration(e => {
        if (e.affectsConfiguration('lilysharp.playback.soundFont')) { session?.hub.soundFontChanged(); }
    }));

    // The voices' tracks: Lily#'s stems, the voices alone (Cantoria sings them — seconds), on the score's
    // seconds; sung anew after an edit (onDidChangeStems), each voice track is told its new WAV.
    // (on the recording's seconds for Suonatore's own player on a score with one — Lily#'s request 11: the stems with the
    // recording come on its timeline)
    session.hub.voices = async (file, score, onRecording) => {
        const stems = await api.renderStems(vscode.Uri.file(file), { score: score ?? undefined, ...(onRecording ? {} : { withoutAudio: true }), voicesOnly: true });
        for (const n of stems.notes) { log(`voices: ${n}`); }
        return stems.stems.filter(s => s.kind === 'voice').map(s => ({ name: s.name, file: s.file, at: s.at }));
    };
    context.subscriptions.push(api.onDidChangeStems(uri => { if (uri.scheme === 'file') { void session?.hub.voicesChanged(uri.fsPath); } }));

    const documents = () => vscode.workspace.textDocuments
        .filter(d => d.languageId === 'lilysharp' && d.uri.scheme === 'file').map(d => d.uri.fsPath);
    session.setDocuments(documents());
    context.subscriptions.push(
        vscode.workspace.onDidOpenTextDocument(() => session?.setDocuments(documents())),
        vscode.workspace.onDidCloseTextDocument(() => session?.setDocuments(documents())),
        api.onDidChangeSong(uri => { if (uri.scheme === 'file') { void session?.hub.songChanged(uri.fsPath); } }),
    );
    // What the preview's mixer hears, for Suonatore's own player's tracks (Lily#'s request 1, 2026-12-02).
    session.hub.heard = async (file, score) => api.heard?.(vscode.Uri.file(file), score ? { score } : undefined);
    session.hub.recording = async (file, score) => api.audio?.(vscode.Uri.file(file), score ? { score } : undefined);
    if (api.onDidChangeHeard) {
        context.subscriptions.push(api.onDidChangeHeard(uri => { if (uri.scheme === 'file') { void session?.hub.heardChanged(uri.fsPath); } }));
    }

    const bar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 90);
    bar.command = 'suonatore.showTracks';
    context.subscriptions.push(bar);
    const show = () => {
        const tracks = session?.hub.tracks() ?? [];
        bar.text = `$(radio-tower) ${tracks.length}`;
        bar.tooltip = tracks.length === 0 ? 'Suonatore: no DAW track listens'
            : `Suonatore: ${tracks.length} DAW track(s)\n` + tracks.map(t => `${t.track.part} — ${vscode.workspace.asRelativePath(t.track.path)}`).join('\n');
        if (tracks.length > 0) { bar.show(); } else { bar.hide(); }
    };
    // The preview's Play plays the REAPER whose tracks play the file (owner's request 2026-11-29; Lily#'s setDawPlayer):
    // set while a track of that file in REAPER is connected, unset when none is. Cubase takes no script from outside.
    const players = new Map<string, { uri: vscode.Uri; daw: Daw }>();
    // Cubase (cubaseBridge.ts): our MIDI Remote script, put where Cubase looks (every Documents folder Cubase has made its
    // own in), and the MIDI to it. A-B played once is stopped here when the place heard reaches B (stopAt, by file).
    const midiPort = () => vscode.workspace.getConfiguration('suonatore.cubase').get<string>('midiPort')?.trim() || DEFAULT_PORT;
    const midi = new MidiOut(path.join(context.globalStorageUri.fsPath, 'cubase'), midiPort, log, port => {
        void vscode.window.showWarningMessage(`Suonatore: no MIDI port named "${port}" for Cubase. In loopMIDI, type ${port} as the new port's name and press +, then restart Cubase.`);
    });
    const putBridge = () => {
        for (const docs of documentsFolders()) { if (installBridge(docs, midiPort())) { log(`Cubase: the Suonatore Bridge script (port "${midiPort()}") written to ${bridgeFile(docs)} (Cubase takes it at its next start)`); } }
    };
    putBridge();
    context.subscriptions.push({ dispose: () => midi.dispose() }, vscode.workspace.onDidChangeConfiguration(e => {
        if (e.affectsConfiguration('suonatore.cubase.midiPort')) { midi.dispose(); putBridge(); }
    }));
    const stopAt = new Map<string, number>();
    const pausedAt = new Map<string, number>();
    const songOf = async (uri: vscode.Uri) => api.song(uri);
    const setPlayers = () => {
        const now = new Map<string, { uri: vscode.Uri; daw: Daw; program: string }>();
        for (const t of session?.hub.tracks() ?? []) {
            const daw = t.plugin ? dawOfHost(t.plugin.host)?.daw : undefined;
            if (!t.plugin || (daw !== REAPER && daw !== CUBASE)) { continue; }
            const key = pathKey(t.track.path);
            if (now.has(key)) { continue; }
            // (the REAPER found here, else the one the plugin says it runs in; found is declared further down — a hello
            // may come before its line is reached)
            let program = t.plugin.host.program;
            try { program = found.find(f => f.daw === daw)?.program ?? program; } catch { /* not yet */ }
            now.set(key, { uri: vscode.Uri.file(t.track.path), daw, program });
        }
        for (const [key, p] of players) { if (now.get(key)?.daw !== p.daw) { api.setDawPlayer(p.uri, undefined); players.delete(key); stopAt.delete(key); pausedAt.delete(key); } }
        for (const [key, p] of now) {
            if (players.has(key)) { continue; }
            players.set(key, { uri: p.uri, daw: p.daw });
            const storage = context.globalStorageUri.fsPath;
            if (p.daw === CUBASE) {
                const playing = () => (session?.hub.tracks() ?? []).some(x => pathKey(x.track.path) === key && x.transport?.playing && Date.now() - (x.transportAt ?? 0) < 1500);
                const send = (what: string, q: number, to: number | null | undefined, repeat: boolean | undefined, move: boolean) => {
                    void songOf(p.uri).then(song => {
                        if (move) { pausedAt.delete(key); }
                        midi.send(...playMessages(song, q, to ?? null, repeat === true, move));
                        if (to && !repeat) { stopAt.set(key, to); } else { stopAt.delete(key); }
                        log(`Cubase: ${what} from q ${q}${to ? (repeat ? `, round to ${to}` : `, stopped at ${to}`) : ''}`);
                    }, e => log(`Cubase: could not ${what} — ${e}`));
                };
                api.setDawPlayer(p.uri, {
                    name: 'Cubase',
                    play: (q, to, repeat) => send('play', q, to, repeat, true),
                    loop: (q, to, repeat) => send('set the loop', q, to, repeat, false),
                    // (no pause in Cubase: stopped, the place heard kept; pressed again, the cursor put there and played — Cubase
                    // may have taken its cursor back on Stop: owner's report 2026-11-30, paused, it played on from the start)
                    pause: () => {
                        const t = (session?.hub.tracks() ?? []).find(x => pathKey(x.track.path) === key && x.transport)?.transport;
                        if (playing()) {
                            if (t) { pausedAt.set(key, Math.max(0, t.q - t.lead / 1000 * (t.bpm / 60))); }
                            log(`Cubase: paused at q ${pausedAt.get(key)?.toFixed(2) ?? '(not known)'}`);
                            midi.send(...press(BRIDGE.stop));
                            return;
                        }
                        const q = pausedAt.get(key);
                        log(`Cubase: on from the pause, q ${q?.toFixed(2) ?? '(not known: where Cubase is)'}`);
                        if (q === undefined) { midi.send(...press(BRIDGE.play)); return; }
                        void songOf(p.uri).then(song => midi.send(setTime(1, barsBeats(song, q)), ...press(BRIDGE.play)), () => midi.send(...press(BRIDGE.play)));
                    },
                    stop: () => { stopAt.delete(key); pausedAt.delete(key); midi.send(...press(BRIDGE.stop)); },
                    // Cubase's own sound for an MP4 (capture.ts): bar 1 to the end, through Suonatore Capture on Stereo Out.
                    capture: async (wav, progress, cancel) => {
                        const song = await songOf(p.uri);
                        stopAt.delete(key);
                        pausedAt.delete(key);
                        log(`Cubase: recording its sound for an MP4 into ${wav}`);
                        try {
                            await capture(song, wav, {
                                play: () => midi.send(...playMessages(song, 0, null, false)),
                                stop: () => midi.send(...press(BRIDGE.stop)),
                            }, progress, cancel);
                            log('Cubase: recorded');
                        } catch (e) {
                            log(`Cubase: not recorded — ${e instanceof Error ? e.message : e}`);
                            throw e;
                        }
                    },
                });
                continue;
            }
            api.setDawPlayer(p.uri, {
                name: 'REAPER',
                play: (q, to, repeat) => { void runInReaper(p.program, storage, 'play.lua', reaperPlayScript(q, to ?? null, repeat === true)).then(f => log(`REAPER: play from q ${q}${to ? (repeat ? `, round to ${to}` : `, stopped at ${to}`) : ''} (${f})`), e => log(`REAPER: could not play — ${e}`)); },
                loop: (q, to, repeat) => { void runInReaper(p.program, storage, 'loop.lua', reaperLoopScript(q, to, repeat)).then(() => log(`REAPER: ${to ? (repeat ? `round to ${to}` : `stopped at ${to}`) : 'on to the end'}`), e => log(`REAPER: could not set the loop — ${e}`)); },
                pause: () => { void runInReaper(p.program, storage, 'pause.lua', reaperPauseScript()).then(undefined, e => log(`REAPER: could not pause — ${e}`)); },
                stop: () => { void runInReaper(p.program, storage, 'stop.lua', reaperStopScript()).then(undefined, e => log(`REAPER: could not stop — ${e}`)); },
                // REAPER's own sound for an MP4 (capture.ts): bar 1 to the end, through Suonatore Capture on the master
                // (the set-up puts it there).
                capture: async (wav, progress, cancel) => {
                    const song = await songOf(p.uri);
                    log(`REAPER: recording its sound for an MP4 into ${wav}`);
                    try {
                        await capture(song, wav, {
                            daw: 'REAPER',
                            whereToPut: 'press the plug button to set REAPER up again (it puts Suonatore Capture on the master), or add it to the master track\'s FX yourself',
                            notStarted: 'Is REAPER open on this project?',
                            play: () => { void runInReaper(p.program, storage, 'play.lua', reaperPlayScript(0)).then(undefined, e => log(`REAPER: could not play — ${e}`)); },
                            stop: () => { void runInReaper(p.program, storage, 'stop.lua', reaperStopScript()).then(undefined, e => log(`REAPER: could not stop — ${e}`)); },
                        }, progress, cancel);
                        log('REAPER: recorded');
                    } catch (e) {
                        log(`REAPER: not recorded — ${e instanceof Error ? e.message : e}`);
                        throw e;
                    }
                },
            });
        }
    };
    context.subscriptions.push({ dispose: () => { for (const p of players.values()) { api.setDawPlayer(p.uri, undefined); } players.clear(); } });
    session.hub.onTracksChanged = () => { show(); setPlayers(); };
    show();

    // The DAW's tempo against the score's (Lily# docs/daw-link-design.md §7): told once it differs twice
    // in a row, kept until the DAW is set up again or that bar agrees.
    const tempoBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 89);
    // (the tempo again, not the whole set-up: owner's report 2026-11-29)
    tempoBar.command = { command: 'suonatore.setUpDaw', title: 'Set Up the DAW', arguments: [{ tempoAgain: true }] };
    tempoBar.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
    context.subscriptions.push(tempoBar);
    let lastCheck = 0;
    let lastTempo: { difference: string | null; q: number; bpm: number; playing: boolean } | undefined;
    // Kept once shown, until the DAW is set up again or that bar agrees (tempoCheck.ts TempoWarning).
    const warning = new TempoWarning();
    let toldVoicesSilent = false;
    const showWarning = () => {
        if (warning.shown) {
            tempoBar.text = '$(warning) DAW tempo';
            tempoBar.tooltip = `Suonatore: ${warning.shown.text}. The voices' tracks are silent until the DAW plays the score's tempo (they were sung at it). Click to set the DAW up again with the score's tempo map.`;
            tempoBar.show();
        } else {
            tempoBar.hide();
        }
    };
    // What a test reads (not in the palette): the tracks and the last tempo check.
    context.subscriptions.push(vscode.commands.registerCommand('suonatore._state', () => ({
        tracks: session?.hub.tracks() ?? [], tempo: lastTempo, tempoShown: warning.shown ? tempoBar.tooltip : null,
    })));
    // The preview follows the DAW: its place, ten times a second (the preview runs on between); a stop at once.
    let lastFollow = 0;
    // One track's word for the place (follow.ts): the first to speak leads, per file.
    const leaders = new Map<string, Leader<object>>();
    const transportLog = new TransportLog(path.join(path.dirname(path.dirname(session.file)), 'logs', 'transport.log'));
    session.hub.onTransport = (track, t) => {
        const now = Date.now();
        const key = pathKey(track.path);
        let leader = leaders.get(key);
        if (!leader) { leader = new Leader<object>(); leaders.set(key, leader); }
        const leads = leader.accept(track, now, t.playing ? t.q : undefined, t.playing ? t.bpm / 60 : 0);
        transportLog.add(now, track.part, t.q, t.bpm, t.playing, leads, t.at, t.lead);
        if (!leads) { return; }
        // A-B played once in Cubase: stopped as the place heard (the place told, less the DAW's lead) reaches B.
        const until = stopAt.get(key);
        if (until !== undefined && t.playing && t.q - t.lead / 1000 * (t.bpm / 60) >= until - 0.02) { stopAt.delete(key); midi.send(...press(BRIDGE.stop)); }
        if (!t.playing || now - lastFollow >= 100) {
            lastFollow = now;
            api.follow(vscode.Uri.file(track.path), t.playing ? t : null);
        }
        if (now - lastCheck < 250) { return; }
        lastCheck = now;
        const song = songs.get(`${pathKey(track.path)}\n${track.score ?? ''}`);
        const difference = song ? tempoDifference(song, t) : null;
        lastTempo = { difference, q: t.q, bpm: t.bpm, playing: t.playing };
        warning.check(difference, song ? barAt(song, t.q) : 0, t.playing);
        showWarning();
        // The voices' tracks fall silent while the tempos differ (the plugin does it): said once, with why, so that
        // a voice missing in the DAW is not a mystery (owner's request 2026-11-29: Cubase played a fixed 120 bpm).
        if (!warning.shown) { toldVoicesSilent = false; return; }
        if (toldVoicesSilent) { return; }
        const here = (session?.hub.tracks() ?? []).filter(x => pathKey(x.track.path) === key);
        const voices = here.filter(x => isVoice(x.track)).map(x => x.track.part);
        if (voices.length === 0) { return; }
        toldVoicesSilent = true;
        const daw = here.find(x => x.plugin?.host.name)?.plugin?.host.name || 'The DAW';
        void vscode.window.showWarningMessage(
            `Suonatore: ${voices.join(', ')} ${voices.length === 1 ? 'is' : 'are'} silent — ${warning.shown.text.replace('the DAW', daw)}. A voice was sung at the score's tempo and cannot follow another; it sounds again once ${daw}'s tempo is the score's.`,
            'Set Up the DAW').then(choice => { if (choice) { void vscode.commands.executeCommand('suonatore.setUpDaw', { tempoAgain: true }); } });
    };

    // The DAWs installed (daws.ts): a few files' existence, no DAW started. One button (the editor's title,
    // a .lys) for them all, shown only when one is found (the context key suonatore.dawFound). Looked for
    // when Suonatore starts, when a DAW's setting changes, and when the window comes back to the front (a
    // DAW installed meanwhile); and a plugin's hello says which DAW it runs in and where — a DAW installed
    // in a place of its own is remembered from it (owner's decisions 2026-11-29).
    const setting = (daw: Daw, key: string) => vscode.workspace.getConfiguration(`suonatore.${daw.id}`).get<string>(key) ?? '';
    let found: Found[] = [];
    let said = '';
    // Nothing waits on it (findDaws asks the file system without blocking; a network path that is not
    // there takes a second); a look while one is under way asks for one more after it, not a second at once.
    let looking: Promise<void> | undefined, again = false;
    // Where Windows says the DAWs were installed (dawRegistry.ts, about 0.2 s through reg.exe): read at the start
    // and on a setting's change, and again on the window's focus only when it is a few minutes old.
    let registry: Promise<Record<string, string[]>> | undefined, registryAt = 0;
    const registered = (fresh: boolean) => {
        if (!registry || fresh || Date.now() - registryAt > 5 * 60 * 1000) { registry = registeredPrograms(); registryAt = Date.now(); }
        return registry;
    };
    let freshRegistry = true;
    const look = (): Promise<void> => {
        if (looking) { again = true; return looking; }
        looking = (async () => {
            do {
                again = false;
                const fresh = freshRegistry;
                freshRegistry = false;
                found = await findDaws(setting, DAWS, undefined, context.globalState.get<Record<string, string>>('dawPrograms') ?? {}, await registered(fresh));
            } while (again);
            void vscode.commands.executeCommand('setContext', 'suonatore.dawFound', found.length > 0);
            const now = found.length > 0 ? `DAWs found: ${found.map(f => `${f.daw.name} (${f.program})`).join(', ')}` : 'no DAW Suonatore knows is installed';
            if (now !== said) { log(now); said = now; }
        })().finally(() => { looking = undefined; });
        return looking;
    };
    void look();
    context.subscriptions.push(
        vscode.workspace.onDidChangeConfiguration(e => { if (DAWS.some(d => e.affectsConfiguration(`suonatore.${d.id}`))) { freshRegistry = true; void look(); } }),
        vscode.window.onDidChangeWindowState(s => { if (s.focused) { void look(); } }),
    );
    session.hub.onHello = plugin => {
        const from = dawOfHost(plugin.host);
        if (!from || found.some(f => f.daw === from.daw && f.program === from.program)) { return; }
        const known = context.globalState.get<Record<string, string>>('dawPrograms') ?? {};
        if (known[from.daw.id] === from.program) { return; }
        void context.globalState.update('dawPrograms', { ...known, [from.daw.id]: from.program }).then(look);
    };

    // The plug button: the whole set-up (a DAW that cannot be set up from outside shows its first steps). The DAW tempo
    // warning and the voices' notice: { tempoAgain } — the tempo map to bring in again (owner's report 2026-11-29: Cubase
    // closed, the plug button showed the tempo's steps, guessed from tracks still connected).
    context.subscriptions.push(vscode.commands.registerCommand('suonatore.setUpDaw', async (how?: { tempoAgain?: boolean }) => {
        const editor = vscode.window.activeTextEditor;
        const doc = editor?.document.languageId === 'lilysharp' ? editor.document
            : vscode.workspace.textDocuments.find(d => d.languageId === 'lilysharp' && d.uri.scheme === 'file');
        if (!doc || doc.uri.scheme !== 'file') { void vscode.window.showWarningMessage('Suonatore: open a .lys first.'); return; }
        if (found.length === 0) { await look(); }
        if (found.length === 0) {
            void vscode.window.showErrorMessage(`Suonatore: no DAW it knows (${DAWS.map(d => d.name).join(', ')}) was found. If yours is installed elsewhere, set suonatore.<daw>.program.`);
            return;
        }
        // One DAW: that one. Several: which, the one chosen last first.
        const last = context.globalState.get<string>('lastDaw');
        const offer = inOffer(found, last);
        const chosen = offer.length === 1 ? offer[0] : (await vscode.window.showQuickPick(
            offer.map(f => ({ label: f.daw.name, description: f.program, f })), { title: 'Suonatore: set up which DAW for this score?' }))?.f;
        if (!chosen) { return; }
        await context.globalState.update('lastDaw', chosen.daw.id);
        const song = await api.song(doc.uri);
        if (song.Error) { void vscode.window.showErrorMessage(`Suonatore: the score has errors — ${song.Error}`); return; }
        const title = path.basename(doc.uri.fsPath, path.extname(doc.uri.fsPath));
        try {
            log(await chosen.daw.setUp(chosen.program, {
                lys: doc.uri.fsPath, score: null, song, title, setting: key => setting(chosen.daw, key), storage: context.globalStorageUri.fsPath,
                // (the tracks of this file in THAT DAW: the same score open in REAPER says nothing of Cubase's tracks —
                // owner's report 2026-11-29: Cubase closed, its first steps were not shown)
                connected: (session?.hub.tracks() ?? []).filter(t => pathKey(t.track.path) === pathKey(doc.uri.fsPath) && t.plugin && dawOfHost(t.plugin.host)?.daw === chosen.daw).map(t => t.track.part),
                tempoAgain: how?.tempoAgain === true,
                // The steps in a panel of their own, a Copy button beside each path (guidePanel.ts).
                guide: markdown => showGuide(`${chosen.daw.name} steps for ${title}`, markdown),
            }));
        } catch (e) {
            void vscode.window.showErrorMessage(`Suonatore: ${chosen.daw.name} could not be set up — ${e instanceof Error ? e.message : String(e)}`);
            return;
        }
        if (chosen.daw === REAPER) { autoTempo?.written(pathKey(doc.uri.fsPath), song); }
        warning.reset();
        showWarning();
    }));

    // The score's tempo changed: written into REAPER by itself (owner's decision 2026-11-29) — the tempo map
    // and the markers alone, into a REAPER whose plugins play this file, once the change rests, not while it
    // plays. The setting suonatore.reaper.autoTempo turns it off (the warning then says to set up again).
    autoTempo = new AutoTempo<LinkSong>({
        restMs: 2000, retryMs: 1000, keyOf: s => s.TempoKey,
        reaperFor: key => {
            if (!vscode.workspace.getConfiguration('suonatore.reaper').get<boolean>('autoTempo', true)) { return undefined; }
            const t = (session?.hub.tracks() ?? []).find(x => pathKey(x.track.path) === key && x.plugin && dawOfHost(x.plugin.host)?.daw === REAPER);
            return t ? (found.find(f => f.daw === REAPER)?.program ?? t.plugin!.host.program) : undefined;
        },
        // (a track's "playing" heard more than 1.5 s ago is stale: a track the DAW mutes stops being processed and
        // tells no stop — owner's report 2026-11-29: the second tempo change waited for ever on the muted melody)
        playing: key => (session?.hub.tracks() ?? []).some(x => pathKey(x.track.path) === key && x.transport?.playing && Date.now() - (x.transportAt ?? 0) < 1500),
        write: async (key, song, program) => {
            const lys = paths.get(key) ?? key;
            const title = path.basename(lys, path.extname(lys));
            try {
                log(await REAPER.setUp(program, {
                    lys, score: null, song, title, setting: k => setting(REAPER, k), storage: context.globalStorageUri.fsPath,
                    connected: [], guide: async () => { }, tempoOnly: true,
                }));
                warning.reset();
                showWarning();
                vscode.window.setStatusBarMessage(`$(sync) Suonatore: the tempo map of ${title} written into REAPER`, 4000);
            } catch (e) {
                log(`the tempo map could not be written into REAPER: ${e instanceof Error ? e.message : String(e)}`);
            }
        },
    });
    context.subscriptions.push({ dispose: () => autoTempo?.dispose() });

    // The instruments without a DAW (instruments.ts, docs/host-design.md — a prototype).
    setUpInstruments(context, api, log, pathKey);

    context.subscriptions.push(vscode.commands.registerCommand('suonatore.showTracks', async () => {
        const tracks = session?.hub.tracks() ?? [];
        if (tracks.length === 0) { void vscode.window.showInformationMessage('Suonatore: no DAW track listens.'); return; }
        await vscode.window.showQuickPick(tracks.map(t => ({
            label: t.track.part,
            description: `${vscode.workspace.asRelativePath(t.track.path)}${t.track.score ? ` · score ${t.track.score}` : ''}`,
            detail: `${t.status?.startsWith('ok') || !t.status ? 'playing its part' : t.status.replace('\n', ': ')}${t.plugin?.name ? ` · ${t.plugin.name} ${t.plugin.version}` : ''}`,
        })), { title: 'Suonatore: the DAW\'s tracks' });
    }));
}

export async function deactivate(): Promise<void> {
    await session?.close();
    session = undefined;
}
