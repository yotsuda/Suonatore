// Suonatore in VS Code: the session the DAW's plugins reach (docs/DESIGN.md §2), with the songs from
// Lily#'s exports (Lily# docs/daw-link-design.md §4) and the status bar saying how many tracks listen.

import * as vscode from 'vscode';
import { LINK_VERSION, type LinkSong } from './lily.ts';
import { Session } from './server.ts';

interface LilySharpLink {
    linkVersion: number;
    song(lys: vscode.Uri, options?: { score?: string }): Promise<LinkSong>;
    onDidChangeSong: vscode.Event<vscode.Uri>;
}

let session: Session | undefined;

export async function activate(context: vscode.ExtensionContext): Promise<void> {
    const out = vscode.window.createOutputChannel('Suonatore');
    context.subscriptions.push(out);
    const log = (s: string) => out.appendLine(s);

    const lily = vscode.extensions.getExtension<LilySharpLink>('yotsuda.lilysharp');
    const api = lily && (lily.isActive ? lily.exports : await lily.activate());
    if (!api || api.linkVersion !== LINK_VERSION) {
        const found = api ? `linkVersion ${String(api.linkVersion)}` : 'no Lily# extension';
        log(`Suonatore needs Lily# with linkVersion ${LINK_VERSION} (found ${found})`);
        void vscode.window.showWarningMessage(`Suonatore needs a Lily# that gives the song to a DAW (linkVersion ${LINK_VERSION}); found ${found}.`);
        return;
    }

    session = await Session.open({
        songs: { song: (path, score) => api.song(vscode.Uri.file(path), score ? { score } : undefined) },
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
