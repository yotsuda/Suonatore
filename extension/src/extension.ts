// Suonatore in VS Code: the session the DAW's plugins reach (docs/DESIGN.md §2), with the songs from
// Lily#'s exports (Lily# docs/daw-link-design.md §4) and the status bar saying how many tracks listen.

import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { pathKey } from './hub.ts';
import { LINK_VERSION, type LinkSong } from './lily.ts';
import { installPlugin } from './plugin.ts';
import { DEFAULT_INSTRUMENT, reaperSetupScript } from './reaper.ts';
import { Session } from './server.ts';
import { tempoDifference } from './tempoCheck.ts';

/** reaper.exe: the setting's, else where REAPER installs itself. */
function reaperProgram(setting: string): string | undefined {
    const candidates = setting ? [setting] : process.platform === 'win32'
        ? [path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'REAPER (x64)', 'reaper.exe'), path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'REAPER', 'reaper.exe')]
        : process.platform === 'darwin' ? ['/Applications/REAPER.app/Contents/MacOS/REAPER'] : ['/usr/local/bin/reaper', `${process.env.HOME}/opt/REAPER/reaper`];
    return candidates.find(c => fs.existsSync(c));
}

interface LilySharpLink {
    linkVersion: number;
    song(lys: vscode.Uri, options?: { score?: string }): Promise<LinkSong>;
    onDidChangeSong: vscode.Event<vscode.Uri>;
    /** The preview lights the notes where the DAW plays (Lily# docs/daw-link-design.md §6); a Lily#
     *  before it has none. */
    follow?(lys: vscode.Uri, at: { playing: boolean; q: number; bpm: number } | null): void;
}

let session: Session | undefined;

export async function activate(context: vscode.ExtensionContext): Promise<void> {
    const out = vscode.window.createOutputChannel('Suonatore');
    context.subscriptions.push(out);
    const log = (s: string) => out.appendLine(s);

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
    session = await Session.open({
        songs: {
            song: async (path, score) => {
                const song = await api.song(vscode.Uri.file(path), score ? { score } : undefined);
                if (!song.Error) { songs.set(`${pathKey(path)}\n${score ?? ''}`, song); }
                return song;
            },
        },
        log,
    });
    log(`listening on 127.0.0.1:${session.port}; the session's file: ${session.file}`);

    const documents = () => vscode.workspace.textDocuments
        .filter(d => d.languageId === 'lilysharp' && d.uri.scheme === 'file').map(d => d.uri.fsPath);
    session.setDocuments(documents());
    context.subscriptions.push(
        vscode.workspace.onDidOpenTextDocument(() => session?.setDocuments(documents())),
        vscode.workspace.onDidCloseTextDocument(() => session?.setDocuments(documents())),
        api.onDidChangeSong(uri => { if (uri.scheme === 'file') { void session?.hub.songChanged(uri.fsPath); } }),
    );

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
    session.hub.onTracksChanged = show;
    show();

    // The DAW's tempo against the score's (Lily# docs/daw-link-design.md §7): told once it differs twice
    // in a row, gone when it agrees again.
    const tempoBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 89);
    tempoBar.command = 'suonatore.setUpReaper';
    tempoBar.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
    context.subscriptions.push(tempoBar);
    let lastCheck = 0, differs = 0;
    let lastTempo: { difference: string | null; q: number; bpm: number; playing: boolean } | undefined;
    // What a test reads (not in the palette): the tracks and the last tempo check.
    context.subscriptions.push(vscode.commands.registerCommand('suonatore._state', () => ({
        tracks: session?.hub.tracks() ?? [], tempo: lastTempo, tempoShown: tempoBar.text && differs >= 2 ? tempoBar.tooltip : null,
    })));
    // The preview follows the DAW: its place, ten times a second (the preview runs on between); a stop at once.
    let lastFollow = 0;
    session.hub.onTransport = (track, t) => {
        const now = Date.now();
        if (api.follow && (!t.playing || now - lastFollow >= 100)) {
            lastFollow = now;
            api.follow(vscode.Uri.file(track.path), t.playing ? t : null);
        }
        if (now - lastCheck < 250) { return; }
        lastCheck = now;
        const song = songs.get(`${pathKey(track.path)}\n${track.score ?? ''}`);
        const difference = song ? tempoDifference(song, t) : null;
        differs = difference ? differs + 1 : 0;
        lastTempo = { difference, q: t.q, bpm: t.bpm, playing: t.playing };
        if (difference && differs >= 2) {
            tempoBar.text = '$(warning) DAW tempo';
            tempoBar.tooltip = `Suonatore: ${difference}. Click to write the score's tempo map into REAPER.`;
            tempoBar.show();
        } else if (!difference && t.playing) {
            tempoBar.hide();
        }
    };

    context.subscriptions.push(vscode.commands.registerCommand('suonatore.setUpReaper', async () => {
        const editor = vscode.window.activeTextEditor;
        const doc = editor?.document.languageId === 'lilysharp' ? editor.document
            : vscode.workspace.textDocuments.find(d => d.languageId === 'lilysharp' && d.uri.scheme === 'file');
        if (!doc || doc.uri.scheme !== 'file') { void vscode.window.showWarningMessage('Suonatore: open a .lys first.'); return; }
        const song = await api.song(doc.uri);
        if (song.Error) { void vscode.window.showErrorMessage(`Suonatore: the score has errors — ${song.Error}`); return; }
        const config = vscode.workspace.getConfiguration('suonatore.reaper');
        const program = reaperProgram(config.get<string>('program') ?? '');
        if (!program) {
            void vscode.window.showErrorMessage('Suonatore: REAPER was not found. Set suonatore.reaper.program to reaper.exe.');
            return;
        }
        const title = path.basename(doc.uri.fsPath, path.extname(doc.uri.fsPath));
        const script = reaperSetupScript({ path: doc.uri.fsPath, score: null, song, instrument: config.get<string>('instrument') || DEFAULT_INSTRUMENT, title });
        const folder = vscode.Uri.joinPath(context.globalStorageUri, 'reaper');
        await vscode.workspace.fs.createDirectory(folder);
        const file = path.join(folder.fsPath, 'set-up.lua');
        await fs.promises.writeFile(file, script, 'utf8');
        // -nonewinst: into the REAPER already open (its project), else a new one.
        spawn(program, ['-nonewinst', file], { detached: true, stdio: 'ignore' }).unref();
        log(`REAPER set-up for ${title}: ${file}`);
        tempoBar.hide();
        differs = 0;
    }));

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
