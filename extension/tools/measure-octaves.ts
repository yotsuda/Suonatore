// The octaves table the extension carries (src/octaves.ts, octaves.json): every library sound of an instrument kept on this PC
// (Documents\VST3 Presets — HALion Sonic's, as Keep Every Sound keeps them) measured by the host, one at a time, unheard. Only
// the library's sounds go in (a sound of one's own is known by its name: not the table's), the drum kits not at all (their keys
// are drums). What the table has already is not measured again: stopped, it goes on where it was; `--again` measures all.
//
//   node tools/measure-octaves.ts --host <suonatore-host.exe> --plugin <HALion Sonic.vst3> [--name "HALion Sonic"] [--again]
//   (tools/measure-octaves.ps1 finds them)

import * as fs from 'node:fs';
import * as path from 'node:path';
import { measureSounds, octavesOf, soundKey } from '../src/octaves.ts';
import { soundFamily } from '../src/soundFamilies.ts';
import { presetRoots, savedSounds } from '../src/soundsOnDisk.ts';
import { presetComponent, soundOfState } from '../src/stateName.ts';

const args = process.argv.slice(2);
const opt = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const host = opt('--host'), plugin = opt('--plugin'), name = opt('--name') ?? 'HALion Sonic';
if (!host || !plugin) { console.error('usage: node tools/measure-octaves.ts --host <suonatore-host.exe> --plugin <instrument.vst3> [--name NAME] [--again]'); process.exit(2); }
const out = path.join(import.meta.dirname, '..', 'octaves.json');
const table: Record<string, number | null> = args.includes('--again') ? {} : JSON.parse(fs.readFileSync(out, 'utf8')) as Record<string, number | null>;
const write = () => fs.writeFileSync(out, JSON.stringify(Object.fromEntries(Object.entries(table).sort(([a], [b]) => a.localeCompare(b))), null, 1) + '\n');

// The sounds to measure: each library sound once (a sound kept under two names, or in Heard and out of it, is one).
const todo = new Map<string, { file: string; name: string }>();
let kits = 0, own = 0;
for (const s of await savedSounds(name, await presetRoots())) {
    const st = soundOfState(presetComponent(fs.readFileSync(s.file)));
    if (!st.library) { own++; continue; }
    if (soundFamily(s.name, st.attributes) === 'drums') { kits++; continue; }
    const key = soundKey(name, s.name, st.library);
    if (!(key in table) && !todo.has(key)) { todo.set(key, { file: s.file, name: s.name }); }
}
console.log(`${todo.size} to measure (${Object.keys(table).length} in the table already, ${kits} kits and ${own} sounds of one's own left out)`);

// In batches: a process for each (a plugin that falls over loses its batch alone).
const BATCH = 40;
const list = [...todo];
const t0 = Date.now();
let done = 0;
for (let i = 0; i < list.length; i += BATCH) {
    const batch = list.slice(i, i + BATCH);
    const byFile = new Map(batch.map(([key, s]) => [s.file, { key, name: s.name }]));
    try {
        await measureSounds(host, plugin, '', batch.map(([, s]) => s.file), m => {
            const s = byFile.get(m.file);
            done++;
            if (!s) { return; }
            if (m.error) { console.log(`${s.name}: ${m.error}`); return; }
            const n = octavesOf(m.keys ?? []);
            table[s.key] = n;
            write();
            const eta = Math.round((Date.now() - t0) / done * (list.length - done) / 60000);
            console.log(`${done}/${list.length} ${s.name}: ${n === null ? '-' : n} (${(m.keys ?? []).map(([k, x]) => `${k}→${x === null ? '-' : x.toFixed(1)}`).join(' ')}) ~${eta} min left`);
        });
    } catch (e) {
        console.log(`a batch failed (${e instanceof Error ? e.message : String(e)}): its sounds are measured the next time`);
    }
}
const moved = Object.values(table).filter(v => v !== null && v !== 0).length;
console.log(`done: ${Object.keys(table).length} sounds in the table, ${moved} of them moved`);
