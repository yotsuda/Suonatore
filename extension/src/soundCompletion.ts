// The sounds at hand offered inside a part header's `sound "…"` (owner's request 2026-12-01: the sounds as soon as `sound` is
// chosen from the completion, without the CodeLens). Lily#'s completion writes `sound ""` and opens the popup between the quotes;
// this lists, instrument by instrument, the instrument alone (its sound chosen in its window) and its saved sounds
// (`PLUGIN/SOUND`, the step keys' own list — soundsOnDisk.ts). The instruments are those the host found the last time it looked,
// else those with a folder of sounds; a drum instrument only for a drum part, and first there.

import type { SavedSound } from './soundsOnDisk.ts';

/** An instrument as the completion knows it: its name, and whether it is a drum instrument. */
export interface KnownInstrument { name: string; drum: boolean }

/** One choice: what is written between the quotes, a word on it, an instrument alone or a sound of one. */
export interface SoundChoice { value: string; detail: string; instrument: boolean }

/** The choices, in the order shown: each instrument, then its saved sounds. */
export function soundChoices(instruments: readonly KnownInstrument[], saved: ReadonlyMap<string, readonly SavedSound[]>, drumPart: boolean): SoundChoice[] {
    const offered = instruments.filter(i => drumPart || !i.drum);
    if (drumPart) { offered.sort((a, b) => Number(b.drum) - Number(a.drum)); }
    const out: SoundChoice[] = [];
    for (const inst of offered) {
        out.push({ value: inst.name, detail: inst.drum ? 'drum instrument — its sound chosen in its window' : 'instrument — its sound chosen in its window', instrument: true });
        for (const s of saved.get(inst.name.toLowerCase()) ?? []) {
            out.push({ value: `${inst.name}/${s.name}`, detail: /[\\/]Heard[\\/]/i.test(s.file) ? 'heard in its window' : 'saved sound', instrument: false });
        }
    }
    return out;
}

/** Where the caret stands for a `sound` value: inside `sound "…"` — the value typed so far starts at `start` (the offset after the
 *  quote), and its closing quote, if written, is at `close` — or after `sound ` with no quote yet (owner's request 2026-12-01:
 *  Ctrl+Space there lists the instruments too), `quoted` false, the choice then written with its quotes. Null elsewhere. */
export function soundValueAt(text: string, offset: number): { start: number; close: number | null; quoted: boolean } | null {
    const lineStart = text.lastIndexOf('\n', offset - 1) + 1;
    const before = text.slice(lineStart, offset);
    const bare = /(^|[\s{;])sound[ \t]+([^\s"{};]*)$/.exec(before);
    if (bare) { return { start: offset - bare[2].length, close: null, quoted: false }; }
    const m = /(^|[\s{;])sound[ \t]+"([^"\n]*)$/.exec(before);
    if (!m) { return null; }
    const start = offset - m[2].length;
    const close = text.indexOf('"', offset);
    const eol = text.indexOf('\n', offset);
    return { start, close: close >= 0 && (eol < 0 || close < eol) ? close : null, quoted: true };
}

/** A part header that makes a drum part: `clef percussion`, or the kit's channel (`midiChannel 10`). */
export function isDrumHeader(header: string): boolean {
    return /\bclef\s+percussion\b/.test(header) || /\bmidiChannel\s+10\b/.test(header);
}
