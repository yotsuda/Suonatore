// An instrument's saved sounds read from the disk (src/soundsOnDisk.ts): its folder under any vendor's, any depth, the
// user's own first, in the host's order.
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { savedSounds } from '../src/soundsOnDisk.ts';

test('the sounds of a plugin by its name, Heard too, the first root first, sorted as the host sorts', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'suonatore-sounds-'));
    const put = (p: string) => { fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true }); fs.writeFileSync(path.join(dir, p), p); };
    put('docs/Steinberg Media Technologies/HALion Sonic/Glass Tines.vstpreset');
    put('docs/Steinberg Media Technologies/HALion Sonic/acid Junkies.vstpreset');
    put('docs/Steinberg Media Technologies/HALion Sonic/Heard/[GM 040] Synth Bass 2.vstpreset');
    put('docs/Steinberg Media Technologies/HALion Sonic/notes.txt');
    put('docs/Steinberg Media Technologies/Groove Agent SE/Brush Kit CD.vstpreset');
    put('data/Steinberg Media Technologies/halion sonic/Glass Tines.vstpreset');   // (a second of that name: the user's wins)
    put('data/Other/HALion Sonic/Zither.vstpreset');
    const list = await savedSounds('HALion Sonic', [path.join(dir, 'docs'), path.join(dir, 'data'), path.join(dir, 'none')]);
    assert.deepEqual(list.map(s => s.name), ['[GM 040] Synth Bass 2', 'acid Junkies', 'Glass Tines', 'Zither']);
    assert.ok(list.find(s => s.name === 'Glass Tines')!.file.includes(`${path.sep}docs${path.sep}`));
    assert.deepEqual(await savedSounds('Omnivocal', [path.join(dir, 'docs')]), []);
    fs.rmSync(dir, { recursive: true, force: true });
});
