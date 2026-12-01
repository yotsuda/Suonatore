// The name of the sound an instrument's state holds — what was chosen in its window, which VST3 gives no way to ask
// (owner's question 2026-12-01: "the right name"). Read from the state itself, where a plugin keeps it: HALion Sonic's
// (and Steinberg's like it) is a header, then zlib — a tree. Under `programs`, the first program's node (seen 2026-12-01):
//   chosen:  … name · [GM 001] Acoustic Grand Piano · attributes · Category · Piano · … · path · vstsound:\\…\Program\[GM 001] Acoustic Grand Piano.vstpreset
//   Init:    … name · attributes · Category · Empty · …     (no name: the next key follows at once)
// (a short run of one character before a value is its length, printable by chance: "!" before the piano's name).
// Undocumented: a state not of that shape gives nothing, and the editor asks for a name instead.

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
    return text.split(/[\u0000-\u001f\u007f�﻿]+/).filter(s => s.length > 0);
}

/** The keys a program's node has after its name: met where a name was looked for, there was none. */
const KEYS = new Set(['attributes', 'Category', 'path', 'plugid', 'fattributes', 'uid', 'name', 'layers', 'midiModules']);

export interface StateSound {
    /** The state is of the shape that names its sound (so even `Init` says the instrument's sounds can be read). */
    namesSounds: boolean;
    /** No sound loaded (HALion Sonic's `Init`: its first program's name empty, its category Empty). */
    empty: boolean;
    /** The sound's name, or null. */
    name: string | null;
}

export function soundOfState(state: Uint8Array): StateSound {
    const words = runs(stateText(state));
    const at = words.indexOf('programs');
    if (at < 0) { return { namesSounds: false, empty: false, name: null }; }
    // The first program's node: from its `name` to the next program's.
    const n = words.indexOf('name', at + 1);
    if (n < 0) { return { namesSounds: true, empty: true, name: null }; }
    let value = words[n + 1] ?? '';
    if (value.length === 1 && words[n + 2] !== undefined && !KEYS.has(words[n + 2])) { value = words[n + 2]; }   // (a length before it)
    const next = words.indexOf('name', n + 1);
    const node = words.slice(n, next < 0 ? Math.min(words.length, n + 80) : next);
    const category = node[node.indexOf('Category') + 1];
    if (KEYS.has(value) || value.trim() === '' || (node.includes('Category') && category === 'Empty')) {
        return { namesSounds: true, empty: true, name: null };
    }
    // Its preset's file, when the name read is odd: the file's name.
    const file = node.find(w => /\.vstpreset$/i.test(w));
    const fromFile = file ? /([^\\/]+)\.vstpreset$/i.exec(file)?.[1] ?? null : null;
    return { namesSounds: true, empty: false, name: value.trim() || fromFile };
}

/** Whether the state is of the shape that names its sound — even one with none loaded yet. */
export function stateNamesSounds(state: Uint8Array): boolean {
    return soundOfState(state).namesSounds;
}

/** The name of the sound loaded into the instrument's first slot, or null when there is none or the state does not say. */
export function soundNameOfState(state: Uint8Array): string | null {
    return soundOfState(state).name;
}
