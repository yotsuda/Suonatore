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

/** The keys a program's node has: met where a value was looked for, there was none. */
const KEYS = new Set(['attributes', 'Category', 'SubCategory', 'MusicalCharacter', 'MusicalGmSound', 'MusicalStyle', 'MusicalSubStyle',
    'AgentFlags', 'AgentType', 'path', 'plugid', 'fattributes', 'uid', 'name', 'layers', 'midiModules']);

/** What the sound says it is (its MediaBay attributes, 2026-12-01: HALion Sonic's Category Bass / SubCategory Synth Bass /
 *  MusicalCharacter …|Distorted|… / MusicalGmSound 40 — General MIDI's number from 1; Groove Agent SE's Drum&Perc). */
export interface SoundAttributes {
    category: string | null;
    subCategory: string | null;
    character: string | null;
    /** General MIDI's program, from 0 (the attribute counts from 1). */
    gmProgram: number | null;
}

export interface StateSound {
    /** The state is of the shape that names its sound (so even `Init` says the instrument's sounds can be read). */
    namesSounds: boolean;
    /** No sound loaded (HALion Sonic's `Init`: its first program's name empty, its category Empty). */
    empty: boolean;
    /** The sound's name, or null. */
    name: string | null;
    attributes: SoundAttributes;
    /** The library's sound it was made from, as its `path` says — `vstsound:\\<the library's GUID>\…\Program\NAME.vstpreset`
     *  without its `vstsound:\\` (2026-12-13: one GUID is a whole library — Fingered Music Man and Dark Precision share it);
     *  the same for every copy of it, under any name. Null: none said. */
    library: string | null;
}

const NO_ATTRIBUTES: SoundAttributes = { category: null, subCategory: null, character: null, gmProgram: null };

/** A key's value in a node: the run after it — or the one after that, when the first is a lone character (a length
 *  before it, printable by chance: "(" or "9" before a character's words) and the next is no key. `numeric`: the value is
 *  a number, and a lone digit is it (General MIDI's 1). */
function valueOf(node: string[], key: string, numeric = false): string | null {
    const i = node.indexOf(key);
    if (i < 0 || i + 1 >= node.length) { return null; }
    let v = node[i + 1];
    if (KEYS.has(v)) { return null; }
    if (v.length === 1 && !(numeric && /^\d$/.test(v)) && node[i + 2] !== undefined && !KEYS.has(node[i + 2])) { v = node[i + 2]; }
    return v.trim() || null;
}

/** The component's state inside a .vstpreset (its "Comp" chunk), else the bytes as they are. */
export function presetComponent(bytes: Uint8Array): Uint8Array {
    const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (b.length < 48 || b.toString('latin1', 0, 4) !== 'VST3') { return bytes; }
    const list = Number(b.readBigInt64LE(40));
    if (list + 8 > b.length || b.toString('latin1', list, list + 4) !== 'List') { return b.subarray(48); }
    const count = b.readInt32LE(list + 4);
    for (let i = 0; i < count; i++) {
        const at = list + 8 + i * 20;
        if (at + 20 > b.length) { break; }
        if (b.toString('latin1', at, at + 4) === 'Comp') {
            const offset = Number(b.readBigInt64LE(at + 4)), size = Number(b.readBigInt64LE(at + 12));
            return b.subarray(offset, offset + size);
        }
    }
    return b.subarray(48);
}

export function soundOfState(state: Uint8Array): StateSound {
    const words = runs(stateText(state));
    const at = words.indexOf('programs');
    if (at < 0) { return { namesSounds: false, empty: false, name: null, attributes: NO_ATTRIBUTES, library: null }; }
    // The first program's node: from its `name` to the next program's.
    const n = words.indexOf('name', at + 1);
    if (n < 0) { return { namesSounds: true, empty: true, name: null, attributes: NO_ATTRIBUTES, library: null }; }
    let value = words[n + 1] ?? '';
    if (value.length === 1 && words[n + 2] !== undefined && !KEYS.has(words[n + 2])) { value = words[n + 2]; }   // (a length before it)
    const next = words.indexOf('name', n + 1);
    const node = words.slice(n, next < 0 ? Math.min(words.length, n + 80) : next);
    const category = valueOf(node, 'Category');
    if (KEYS.has(value) || value.trim() === '' || category === 'Empty') {
        return { namesSounds: true, empty: true, name: null, attributes: NO_ATTRIBUTES, library: null };
    }
    const gm = Number(valueOf(node, 'MusicalGmSound', true));
    const attributes: SoundAttributes = {
        category, subCategory: valueOf(node, 'SubCategory'), character: valueOf(node, 'MusicalCharacter'),
        gmProgram: Number.isInteger(gm) && gm >= 1 && gm <= 128 ? gm - 1 : null,
    };
    // Its preset's file, when the name read is odd: the file's name.
    const file = node.find(w => /\.vstpreset$/i.test(w));
    const fromFile = file ? /([^\\/]+)\.vstpreset$/i.exec(file)?.[1] ?? null : null;
    const library = file && /^vstsound:[\\/]+/i.test(file) ? file.replace(/^vstsound:[\\/]+/i, '').replace(/\\/g, '/') : null;
    return { namesSounds: true, empty: false, name: value.trim() || fromFile, attributes, library };
}

/** Whether the state is of the shape that names its sound — even one with none loaded yet. */
export function stateNamesSounds(state: Uint8Array): boolean {
    return soundOfState(state).namesSounds;
}

/** The name of the sound loaded into the instrument's first slot, or null when there is none or the state does not say. */
export function soundNameOfState(state: Uint8Array): string | null {
    return soundOfState(state).name;
}
