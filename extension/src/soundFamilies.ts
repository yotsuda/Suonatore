// What family each saved sound is of (owner's request 2026-12-04: "a part whose midiInstrument is a bass should step through
// bass sounds alone" — Up and Down went through the whole of HALion Sonic's list, pianos and pads among a bass part's
// choices). General MIDI's families, a part's from its program, a sound's from what it says of itself: its General MIDI number
// when it has one, else its MediaBay category (stateName.ts), else its name; null when none says. A drum kit is a family of
// its own (owner's request 2026-12-02: a `clef percussion` part's sounds are kits alone). Reading every file takes long (the
// owner's 1,468 HALion Sonic sounds: 15 s), so each file's family is kept on the disk, by its size and time, and read once.

import * as fs from 'node:fs';
import * as path from 'node:path';
import { soundKind } from './audition.ts';
import { presetComponent, soundOfState, type SoundAttributes } from './stateName.ts';
import type { SavedSound } from './soundsOnDisk.ts';

export type SoundFamily = 'piano' | 'chromatic' | 'organ' | 'guitar' | 'bass' | 'strings' | 'vocal' | 'brass' | 'woodwind'
    | 'synthLead' | 'synthPad' | 'fx' | 'ethnic' | 'percussive' | 'drums';

/** The words a step's message names a family by. */
export const FAMILY_WORDS: Record<SoundFamily, string> = {
    piano: 'piano', chromatic: 'chromatic percussion', organ: 'organ', guitar: 'guitar', bass: 'bass', strings: 'string',
    vocal: 'vocal', brass: 'brass', woodwind: 'woodwind', synthLead: 'synth lead', synthPad: 'synth pad', fx: 'effect',
    ethnic: 'ethnic', percussive: 'percussion', drums: 'drum kit',
};

/** General MIDI's program (from 0) as a family: its eights, the string ensembles (48–51) with the strings, the choirs apart,
 *  the orchestra hit and the sound effects with the synth effects, and reed and pipe as the woodwinds. */
export function programFamily(program: number): SoundFamily {
    if (program < 8) { return 'piano'; }
    if (program < 16) { return 'chromatic'; }
    if (program < 24) { return 'organ'; }
    if (program < 32) { return 'guitar'; }
    if (program < 40) { return 'bass'; }
    if (program < 52) { return 'strings'; }
    if (program < 55) { return 'vocal'; }
    if (program === 55) { return 'fx'; }
    if (program < 64) { return 'brass'; }
    if (program < 80) { return 'woodwind'; }
    if (program < 88) { return 'synthLead'; }
    if (program < 96) { return 'synthPad'; }
    if (program < 104) { return 'fx'; }
    if (program < 112) { return 'ethnic'; }
    if (program < 120) { return 'percussive'; }
    return 'fx';
}

const has = (s: string | null, re: RegExp) => s !== null && re.test(s);

/** A sound's family from what it says (HALion Sonic's MediaBay categories: Piano, Keyboard, Chromatic Perc, Organ, Accordion,
 *  Guitar/Plucked, Bass, Strings, Vocal, Brass, Woodwinds, Synth Lead, Synth Pad, Synth Comp, Musical FX, Sound FX, Ethnic,
 *  Drum&Perc), else its name; null when neither says. */
export function soundFamily(name: string, a: SoundAttributes | null): SoundFamily | null {
    const gm = a?.gmProgram ?? null, cat = a?.category ?? null, sub = a?.subCategory ?? null;
    // (a General MIDI program is pitched, Drum&Perc though it says: [GM 117] Taiko Drum — played on a staff)
    if (gm === null && soundKind(name, a) === 'drums') { return 'drums'; }
    if (gm !== null) { return programFamily(gm); }
    if (cat !== null) {
        if (has(cat, /^Bass$/i) || (has(sub, /\bBass\b/i) && !has(cat, /Drum|Perc/i))) { return 'bass'; }
        if (has(cat, /^(Piano|Keyboard)$/i)) { return 'piano'; }
        if (has(cat, /Chromatic/i)) { return 'chromatic'; }
        if (has(cat, /^(Organ|Accordion)$/i)) { return 'organ'; }
        if (has(cat, /Guitar|Plucked/i)) { return 'guitar'; }
        if (has(cat, /^Strings$/i)) { return 'strings'; }
        if (has(cat, /Vocal|Choir/i)) { return 'vocal'; }
        if (has(cat, /^Brass$/i)) { return 'brass'; }
        if (has(cat, /Woodwind|Reed|Pipe/i)) { return 'woodwind'; }
        if (has(cat, /Synth Lead/i)) { return 'synthLead'; }
        if (has(cat, /Synth (Pad|Comp)/i)) { return 'synthPad'; }
        if (has(cat, /FX/i)) { return 'fx'; }
        if (has(cat, /Ethnic|World/i)) { return 'ethnic'; }
        if (has(cat, /Drum|Perc/i)) { return 'percussive'; }
    }
    // Its name (woodwinds before the basses: a bassoon is not a bass).
    if (/flute|piccolo|clarinet|oboe|bassoon|sax|recorder|whistle/i.test(name)) { return 'woodwind'; }
    if (/\bbass(es)?\b|fretless/i.test(name)) { return 'bass'; }
    if (/guitar|gtr|strat|tele|nylon|ukulele|mandolin/i.test(name)) { return 'guitar'; }
    if (/piano|rhodes|wurli|clav|harpsichord|e\.? ?piano/i.test(name)) { return 'piano'; }
    if (/organ|accordion|harmonica/i.test(name)) { return 'organ'; }
    if (/violin|viola|cello|strings|contrabass/i.test(name)) { return 'strings'; }
    if (/choir|vox|voice|aah|ooh/i.test(name)) { return 'vocal'; }
    if (/trumpet|trombone|horn|brass|tuba/i.test(name)) { return 'brass'; }
    if (/\bpad\b/i.test(name)) { return 'synthPad'; }
    if (/\blead\b/i.test(name)) { return 'synthLead'; }
    return null;
}

interface Known { size: number; mtime: number; family: SoundFamily | null }

export class SoundFamilies {
    private readonly known = new Map<string, Known>();
    private readonly checked = new Map<string, Promise<SoundFamily | null>>();   // (this session's answers)
    private readonly loaded: Promise<void>;
    private saving: NodeJS.Timeout | undefined;
    private readonly file: string;

    /** `file`: where what is known is kept (JSON). */
    constructor(file: string) {
        this.file = file;
        this.loaded = fs.promises.readFile(file, 'utf8').then(text => {
            for (const [f, k] of Object.entries(JSON.parse(text) as Record<string, Known>)) { this.known.set(f, k); }
        }).catch(() => undefined);
    }

    /** Each of `sounds`' family, by its file (a file not read: null). */
    async families(sounds: readonly SavedSound[]): Promise<Map<string, SoundFamily | null>> {
        await this.loaded;
        const out = new Map<string, SoundFamily | null>();
        // (a few at a time: the disk, not the event loop, is the limit)
        let next = 0;
        await Promise.all(Array.from({ length: 4 }, async () => {
            while (next < sounds.length) {
                const s = sounds[next++];
                out.set(s.file, await this.familyOf(s));
            }
        }));
        return out;
    }

    /** The files of `sounds` that are drum kits. */
    async drumFiles(sounds: readonly SavedSound[]): Promise<Set<string>> {
        const families = await this.families(sounds);
        return new Set([...families].filter(([, f]) => f === 'drums').map(([file]) => file));
    }

    /** Files saved anew (a sound kept): looked at again. */
    forget(): void { this.checked.clear(); }

    private familyOf(s: SavedSound): Promise<SoundFamily | null> {
        let answer = this.checked.get(s.file);
        if (!answer) { answer = this.read(s); this.checked.set(s.file, answer); }
        return answer;
    }

    private async read(s: SavedSound): Promise<SoundFamily | null> {
        try {
            const st = await fs.promises.stat(s.file);
            const k = this.known.get(s.file);
            if (k && k.size === st.size && k.mtime === st.mtimeMs) { return k.family; }
            let attributes = null;
            try { attributes = soundOfState(presetComponent(await fs.promises.readFile(s.file))).attributes; } catch { /* its name alone */ }
            const family = soundFamily(s.name, attributes);
            this.known.set(s.file, { size: st.size, mtime: st.mtimeMs, family });
            this.save();
            return family;
        } catch {
            return null;
        }
    }

    private save(): void {
        if (this.saving) { return; }
        this.saving = setTimeout(() => {
            this.saving = undefined;
            void fs.promises.mkdir(path.dirname(this.file), { recursive: true })
                .then(() => fs.promises.writeFile(this.file, JSON.stringify(Object.fromEntries(this.known))))
                .catch(() => undefined);
        }, 2000);
    }
}
