// The steps a DAW is set up by (Cubase's), in a panel of their own: the Markdown rendered by VS Code's own
// renderer (markdown.api.render), and a Copy button beside each path (owner's requests 2026-11-29: an untitled
// document asked to be saved at every close; a file written for its preview would be left behind; a path is to
// be copied with one click). No file is written; closing the panel asks nothing. One panel, shown again.

import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';
import { isPath } from './guideCore.ts';

let panel: vscode.WebviewPanel | undefined;

export async function showGuide(title: string, markdown: string): Promise<void> {
    const body = await vscode.commands.executeCommand<string>('markdown.api.render', markdown);
    if (!panel) {
        panel = vscode.window.createWebviewPanel('suonatore.steps', title, vscode.ViewColumn.Beside, { enableScripts: true });
        panel.onDidDispose(() => { panel = undefined; });
        panel.webview.onDidReceiveMessage(async (m: { copy?: unknown; open?: unknown }) => {
            // A link (loopMIDI's page): in the browser.
            if (typeof m.open === 'string' && /^https:\/\//.test(m.open)) { await vscode.env.openExternal(vscode.Uri.parse(m.open)); }
            if (typeof m.copy === 'string') {
                await vscode.env.clipboard.writeText(m.copy);
                vscode.window.setStatusBarMessage(`$(copy) Suonatore: copied ${m.copy}`, 3000);
            }
        });
    }
    panel.title = title;
    const nonce = randomBytes(16).toString('hex');
    panel.webview.html = `<!DOCTYPE html>
<html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">
<style>
  body { font-family: var(--vscode-markdown-font-family, var(--vscode-font-family)); font-size: var(--vscode-markdown-font-size, 14px);
         color: var(--vscode-foreground); background: var(--vscode-editor-background); line-height: 1.6; padding: 0 20px 20px; max-width: 900px; }
  code { font-family: var(--vscode-editor-font-family); background: var(--vscode-textCodeBlock-background); padding: 1px 4px; border-radius: 3px; }
  table { border-collapse: collapse; } th, td { border: 1px solid var(--vscode-panel-border); padding: 4px 10px; text-align: left; }
  blockquote { margin: 0; padding: 4px 12px; border-left: 4px solid var(--vscode-textBlockQuote-border); background: var(--vscode-textBlockQuote-background); }
  .path { display: inline-flex; align-items: center; gap: 6px; flex-wrap: wrap; }
  .copy { font: inherit; font-size: 12px; color: var(--vscode-button-foreground); background: var(--vscode-button-background);
          border: none; border-radius: 3px; padding: 2px 8px; cursor: pointer; }
  .copy:hover { background: var(--vscode-button-hoverBackground); }
</style></head>
<body>${body}
<script nonce="${nonce}">
  const vscode = acquireVsCodeApi();
  const isPath = ${isPath.toString()};
  for (const a of document.querySelectorAll('a[href^="https://"]')) {
    a.addEventListener('click', e => { e.preventDefault(); vscode.postMessage({ open: a.href }); });
  }
  for (const code of document.querySelectorAll('code')) {
    if (code.closest('pre') || !isPath(code.textContent)) continue;
    const wrap = document.createElement('span');
    wrap.className = 'path';
    code.replaceWith(wrap);
    const button = document.createElement('button');
    button.className = 'copy';
    button.textContent = 'Copy';
    button.title = 'Copy the full path';
    button.addEventListener('click', () => {
      vscode.postMessage({ copy: code.textContent.trim() });
      button.textContent = 'Copied!';
      setTimeout(() => { button.textContent = 'Copy'; }, 1500);
    });
    wrap.append(code, button);
  }
</script>
</body></html>`;
    panel.reveal(vscode.ViewColumn.Beside);
}
