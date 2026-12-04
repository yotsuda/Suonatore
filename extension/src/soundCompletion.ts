// The sounds at hand offered inside a part header's `sound "…"` (owner's request 2026-12-01: the sounds as soon as `sound` is
// chosen from the completion, without the CodeLens). Lily#'s completion writes `sound ""` and opens the popup between the quotes;
// this lists, instrument by instrument, the instrument alone (its sound chosen in its window) and its saved sounds
// (`PLUGIN/SOUND`, the step keys' own list — soundsOnDisk.ts). The instruments are those the host found the last time it looked,
// else those with a folder of sounds; a drum instrument only for a drum part, and a drum part percussion alone.

import type { SavedSound } from './soundsOnDisk.ts';
import type { SoundFamily } from './soundFamilies.ts';

/** An instrument as the completion knows it: its name, and whether it is a drum instrument. */
export interface KnownInstrument { name: string; drum: boolean }

/** One choice: what is written between the quotes, a word on it, an instrument alone or a sound of one. */
export interface SoundChoice { value: string; detail: string; instrument: boolean }

/** The choices, in the order shown: each instrument, then its saved sounds. `drumPart`: true — a drum part, percussion
 *  alone (owner's request 2026-12-02): the drum instruments, first, and of the others their drum kits (`drumFiles`, from
 *  soundFamilies.ts), not the instrument alone; false — no drum instrument, and no kit of the others (owner's request
 *  2026-12-02); null — every instrument as found (an expression map's target, of no part). `family`: another part's family
 *  (its program's) and each sound's — an instrument's sounds of that family alone, with those that say nothing of themselves,
 *  as the step keys go (owner's request 2026-12-04); all of them for an instrument with none of that family. */
export function soundChoices(instruments: readonly KnownInstrument[], saved: ReadonlyMap<string, readonly SavedSound[]>, drumPart: boolean | null,
    drumFiles: ReadonlySet<string> = new Set(), family?: { want: SoundFamily; of: ReadonlyMap<string, SoundFamily | null> }): SoundChoice[] {
    const offered = instruments.filter(i => drumPart !== false || !i.drum);
    if (drumPart === true) { offered.sort((a, b) => Number(b.drum) - Number(a.drum)); }
    const out: SoundChoice[] = [];
    for (const inst of offered) {
        const kitsOnly = drumPart === true && !inst.drum;
        const noKits = drumPart === false;
        if (!kitsOnly) {
            out.push({ value: inst.name, detail: inst.drum ? 'drum instrument — its sound chosen in its window' : 'instrument — its sound chosen in its window', instrument: true });
        }
        let sounds = (saved.get(inst.name.toLowerCase()) ?? []).filter(s => !(kitsOnly && !drumFiles.has(s.file) || noKits && drumFiles.has(s.file)));
        if (family && noKits && sounds.some(s => family.of.get(s.file) === family.want)) {
            sounds = sounds.filter(s => { const f = family.of.get(s.file) ?? null; return f === family.want || f === null; });
        }
        for (const s of sounds) {
            out.push({ value: `${inst.name}/${s.name}`, detail: /[\\/]Heard[\\/]/i.test(s.file) ? 'heard in its window' : 'saved sound', instrument: false });
        }
    }
    return out;
}

/** Where the caret stands for a `sound` value: inside `sound "…"` — the value typed so far starts at `start` (the offset after the
 *  quote), and its closing quote, if written, is at `close` — or after `sound ` with no quote yet (owner's request 2026-12-01:
 *  Ctrl+Space there lists the instruments too), `quoted` false, the choice then written with its quotes. Null elsewhere. */
export function soundValueAt(text: string, offset: number, word: 'sound' | 'expression' = 'sound'): { start: number; close: number | null; quoted: boolean } | null {
    const lineStart = text.lastIndexOf('\n', offset - 1) + 1;
    const before = text.slice(lineStart, offset);
    // (an expression map is a top-level item: its word heads the line)
    const head = word === 'sound' ? '(^|[\\s{;])sound' : '^[ \\t]*expression';
    const bare = new RegExp(`${head}[ \\t]+([^\\s"{};]*)$`).exec(before);
    if (bare) { return { start: offset - bare[bare.length - 1].length, close: null, quoted: false }; }
    const m = new RegExp(`${head}[ \\t]+"([^"\\n]*)$`).exec(before);
    if (!m) { return null; }
    const start = offset - m[m.length - 1].length;
    const close = text.indexOf('"', offset);
    const eol = text.indexOf('\n', offset);
    return { start, close: close >= 0 && (eol < 0 || close < eol) ? close : null, quoted: true };
}

/** A part header that makes a drum part: `clef percussion`, or the kit's channel (`midiChannel 10`). */
export function isDrumHeader(header: string): boolean {
    return /\bclef\s+percussion\b/.test(header) || /\bmidiChannel\s+10\b/.test(header);
}
