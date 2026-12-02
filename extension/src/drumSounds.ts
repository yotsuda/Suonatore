// Which saved sounds are drum kits (owner's request 2026-12-02: a `clef percussion` part's `sound "…"` offers percussion
// alone — HALion Sonic's own kits among its many sounds). What a sound says of itself (its MediaBay category, Drum&Perc —
// audition.ts's soundKind) is read from its file; names say too little ("Kick Shop", "Machine Beat" are kits; "Steel
// Drums", "Synth Drum" are not). Reading them all takes long (the owner's 1,468 HALion Sonic sounds heard: 15 s), so what
// each file is is kept on the disk, by its size and time, and read once.

import * as fs from 'node:fs';
import * as path from 'node:path';
import { soundKind } from './audition.ts';
import { presetComponent, soundOfState } from './stateName.ts';
import type { SavedSound } from './soundsOnDisk.ts';

interface Known { size: number; mtime: number; drums: boolean }

export class DrumSounds {
    private readonly known = new Map<string, Known>();
    private readonly checked = new Map<string, Promise<boolean>>();   // (this session's answers)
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

    /** The files of `sounds` that are drum kits. */
    async drumFiles(sounds: readonly SavedSound[]): Promise<Set<string>> {
        await this.loaded;
        const out = new Set<string>();
        // (a few at a time: the disk, not the event loop, is the limit)
        let next = 0;
        await Promise.all(Array.from({ length: 4 }, async () => {
            while (next < sounds.length) {
                const s = sounds[next++];
                if (await this.isDrums(s)) { out.add(s.file); }
            }
        }));
        return out;
    }

    /** Files saved anew (a sound kept): looked at again. */
    forget(): void { this.checked.clear(); }

    private isDrums(s: SavedSound): Promise<boolean> {
        let answer = this.checked.get(s.file);
        if (!answer) { answer = this.read(s); this.checked.set(s.file, answer); }
        return answer;
    }

    private async read(s: SavedSound): Promise<boolean> {
        try {
            const st = await fs.promises.stat(s.file);
            const k = this.known.get(s.file);
            if (k && k.size === st.size && k.mtime === st.mtimeMs) { return k.drums; }
            let attributes = null;
            try { attributes = soundOfState(presetComponent(await fs.promises.readFile(s.file))).attributes; } catch { /* its name alone */ }
            // (a General MIDI program is pitched, Drum&Perc though it says: [GM 117] Taiko Drum, [GM 118] Melodic Tom — played on a
            // staff; the kits have none of their own, [GM 130] Hip Hop counted past the 128)
            const drums = soundKind(s.name, attributes) === 'drums' && attributes?.gmProgram == null;
            this.known.set(s.file, { size: st.size, mtime: st.mtimeMs, drums });
            this.save();
            return drums;
        } catch {
            return false;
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
