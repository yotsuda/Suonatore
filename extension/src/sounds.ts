// A part's VST3 sound in the .lys (owner's decisions 2026-12-01): `sound "PLUGIN/SOUND"` in its header, as a singer's
// voice is written — the instrument, then one of its saved sounds (a .vstpreset). What the editor needs of the text,
// without the language server: the headers and their sounds (for the lenses), the edit that writes one, and the step
// through an instrument's sounds.

/** "PLUGIN/SOUND" read: split at the first slash (a sound's name may have one of its own); the plugin alone: no sound. */
export function parseSound(value: string): { plugin: string; preset: string } {
    const at = value.indexOf('/');
    return at < 0 ? { plugin: value.trim(), preset: '' } : { plugin: value.slice(0, at).trim(), preset: value.slice(at + 1).trim() };
}

export function soundValue(plugin: string, preset: string): string {
    return preset ? `${plugin}/${preset}` : plugin;
}

/** The next sound's index among `names` (as the instrument lists them), or null past either end. As midiInstrument's
 *  step (Lily#, owner's decision 2026-10-24): Up goes to the one before — the list read from the top; the semitone pair a
 *  sound at a time, the octave pair eight. A sound not in the list (or none) steps in from the end it moves from. */
export function stepIndex(names: readonly string[], current: string, direction: 1 | -1, semitone: boolean): number | null {
    if (names.length === 0) { return null; }
    const at = names.findIndex(n => n.toLowerCase() === current.toLowerCase());
    const toward = -direction;   // (Up: earlier in the list)
    if (at < 0) { return toward > 0 ? 0 : names.length - 1; }
    const to = at + toward * (semitone ? 1 : 8);
    if (to < 0 || to >= names.length) {
        // The octave pair stops at the end rather than past it, unless it stands there already.
        if (!semitone && at !== (toward > 0 ? names.length - 1 : 0)) { return toward > 0 ? names.length - 1 : 0; }
        return null;
    }
    return to;
}

export interface PartHeader {
    part: string;
    /** Where `part` starts, and the header's braces: `{` and its `}`. */
    start: number; open: number; close: number;
    /** Its `sound`: the value, the quoted string's place, and where the word begins; null when it writes none. */
    sound: { value: string; start: number; end: number; word: number } | null;
}

/** The part headers of a .lys: `part NAME ["Display"] { … }` (strokes too), their braces matched past strings and comments. */
export function partHeaders(text: string): PartHeader[] {
    const out: PartHeader[] = [];
    const head = /(^|[\s;}])(part|strokes)\s+([^\s{"]+)(\s+"(?:[^"\\]|\\.)*")?\s*\{/g;
    for (let m = head.exec(text); m; m = head.exec(text)) {
        const start = m.index + m[1].length;
        if (inComment(text, start)) { continue; }
        const open = m.index + m[0].length - 1;
        const close = matching(text, open);
        if (close < 0) { continue; }
        const body = text.slice(open + 1, close);
        const s = /\bsound\s+("(?:[^"\\]|\\.)*")/.exec(body);
        out.push({
            part: m[3], start, open, close,
            sound: s ? { value: unquote(s[1]), start: open + 1 + s.index + s[0].length - s[1].length, end: open + 1 + s.index + s[0].length, word: open + 1 + s.index } : null,
        });
    }
    return out;
}

/** The edit that makes `part`'s header say `sound "value"`: its string replaced, else the property added before the
 *  header's `}` — on a line of its own in a header of several lines, else after the last property. Null: no such part. */
export function soundEdit(text: string, part: string, value: string): { start: number; end: number; newText: string } | null {
    const h = partHeaders(text).find(x => x.part === part);
    if (!h) { return null; }
    const quoted = JSON.stringify(value);
    if (h.sound) { return { start: h.sound.start, end: h.sound.end, newText: quoted }; }
    const body = text.slice(h.open + 1, h.close);
    const last = body.trimEnd().length;   // (the body's end, before the spaces ahead of `}`)
    if (last === 0) { return { start: h.open + 1, end: h.close, newText: ` sound ${quoted} ` }; }
    if (body.includes('\n')) {
        const lines = body.slice(0, last).split('\n');
        const indent = /^\s*/.exec(lines[lines.length - 1])![0] || '  ';
        return { start: h.open + 1 + last, end: h.open + 1 + last, newText: `\n${indent}sound ${quoted}` };
    }
    return { start: h.open + 1 + last, end: h.open + 1 + last, newText: `  sound ${quoted}` };
}

/** The edit that takes `part`'s `sound` away (back to Lily#'s sound font): the word, its value and the spaces before them —
 *  the whole line when it stood alone on one. Null: no such part, or none written. */
export function soundRemoval(text: string, part: string): { start: number; end: number; newText: string } | null {
    const s = partHeaders(text).find(x => x.part === part)?.sound;
    if (!s) { return null; }
    let start = s.word;
    while (start > 0 && (text[start - 1] === ' ' || text[start - 1] === '\t')) { start--; }
    let end = s.end;
    if (text[start - 1] === '\n' && (text[end] === '\n' || text.startsWith('\r\n', end))) { start--; if (text[start - 1] === '\r') { start--; } }
    return { start, end, newText: '' };
}

function unquote(s: string): string {
    try { return JSON.parse(s) as string; } catch { return s.slice(1, -1); }
}

/** Whether `at` is inside a // comment on its line. */
function inComment(text: string, at: number): boolean {
    const lineStart = text.lastIndexOf('\n', at - 1) + 1;
    let inString = false;
    for (let i = lineStart; i < at; i++) {
        const c = text[i];
        if (inString) { if (c === '\\') { i++; } else if (c === '"') { inString = false; } continue; }
        if (c === '"') { inString = true; } else if (c === '/' && text[i + 1] === '/') { return true; }
    }
    return false;
}

/** The `}` that closes the `{` at `open`, past strings and // comments; -1 when none does. */
function matching(text: string, open: number): number {
    let depth = 0;
    for (let i = open; i < text.length; i++) {
        const c = text[i];
        if (c === '"') {
            for (i++; i < text.length && text[i] !== '"'; i++) { if (text[i] === '\\') { i++; } }
        } else if (c === '/' && text[i + 1] === '/') {
            const nl = text.indexOf('\n', i);
            if (nl < 0) { return -1; }
            i = nl;
        } else if (c === '{') { depth++; } else if (c === '}' && --depth === 0) { return i; }
    }
    return -1;
}
