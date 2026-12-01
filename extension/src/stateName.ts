// The name of the sound an instrument's state holds — what was chosen in its window, which VST3 gives no way to ask
// (owner's question 2026-12-01: "the right name"). Read from the state itself, where a plugin keeps it: HALion Sonic's
// (and Steinberg's like it) is a header, then zlib — a tree whose program names its preset, e.g.
// `vstsound:\\…\VST3 Presets\Steinberg Media Technologies\HALion Sonic\Program\[GM 001] Acoustic Grand Piano.vstpreset`,
// and `name` / `[GM 001] Acoustic Grand Piano` under `programs` (seen 2026-12-01; an empty one says only `Init`).
// Undocumented: a state not of that shape gives null, and the editor asks for a name instead.

import { inflateSync } from 'node:zlib';

/** The state's text: the zlib after its header when it has one (within its first 64 bytes), else the bytes as they are. */
function stateText(state: Uint8Array): string {
    for (let i = 0; i + 1 < Math.min(state.length, 64); i++) {
        if (state[i] === 0x78 && (state[i + 1] === 0x5e || state[i + 1] === 0x9c || state[i + 1] === 0xda || state[i + 1] === 0x01)) {
            try { return inflateSync(state.subarray(i)).toString('utf8'); } catch { /* not zlib here: look on */ }
        }
    }
    return Buffer.from(state).toString('utf8');
}

/** The runs of text in it (what lies between the binary). */
function runs(text: string): string[] {
    // eslint-disable-next-line no-control-regex
    return text.split(/[\u0000-\u001f\u007f�]+/).filter(s => s.length > 0);
}

/** Whether the state is of the shape that names its sound (HALion Sonic's: a `programs` in its tree) — so even one with
 *  no sound loaded yet (`Init`) says this instrument's sounds can be read (the Save Sound lens is then not needed). */
export function stateNamesSounds(state: Uint8Array): boolean {
    return runs(stateText(state)).includes('programs');
}

/** The name of the sound loaded into the instrument's first slot, or null when the state does not say. */
export function soundNameOfState(state: Uint8Array): string | null {
    const words = runs(stateText(state));
    // The preset a program came from: its file's name.
    for (const w of words) {
        const m = /[\\/]Program[\\/]([^\\/]+)\.vstpreset$/i.exec(w);
        if (m) { return m[1]; }
    }
    // Else the first program's own name.
    const at = words.indexOf('programs');
    if (at >= 0) {
        for (let i = at + 1; i + 1 < words.length; i++) {
            if (words[i] === 'name' && words[i + 1] !== 'Init') { return words[i + 1].trim() || null; }
        }
    }
    return null;
}
