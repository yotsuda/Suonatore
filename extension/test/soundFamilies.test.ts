// What family each saved sound is of (owner's requests 2026-12-02: a drum part's sounds are kits alone; 2026-12-04: a bass
// part steps through bass sounds alone).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { programFamily, SoundFamilies, soundFamily } from '../src/soundFamilies.ts';

const none = { category: null, subCategory: null, character: null, gmProgram: null };

test('a part\'s program: General MIDI\'s families', () => {
    assert.equal(programFamily(0), 'piano');
    assert.equal(programFamily(27), 'guitar');      // electric guitar (clean)
    assert.equal(programFamily(33), 'bass');        // electric bass (finger)
    assert.equal(programFamily(38), 'bass');        // synth bass 1
    assert.equal(programFamily(48), 'strings');     // string ensemble 1
    assert.equal(programFamily(52), 'vocal');       // choir aahs
    assert.equal(programFamily(73), 'woodwind');    // flute
    assert.equal(programFamily(88), 'synthPad');
});

test('a sound: its General MIDI number, else its category, else its name', () => {
    assert.equal(soundFamily('[GM 034] Fingered Bass', { ...none, category: 'Bass', gmProgram: 33 }), 'bass');
    assert.equal(soundFamily('Rubber Synth', { ...none, category: 'Bass', subCategory: 'Synth Bass' }), 'bass');
    assert.equal(soundFamily('Clean Strat Guitar', { ...none, category: 'Guitar/Plucked', subCategory: 'E-Guitar' }), 'guitar');
    assert.equal(soundFamily('Warm Layers', { ...none, category: 'Synth Pad' }), 'synthPad');
    assert.equal(soundFamily('Kick Shop', { ...none, category: 'Drum&Perc' }), 'drums');
    assert.equal(soundFamily('[GM 117] Taiko Drum', { ...none, category: 'Drum&Perc', gmProgram: 116 }), 'percussive');
    assert.equal(soundFamily('Bassoon Solo', none), 'woodwind');
    assert.equal(soundFamily('Fretless Bass', none), 'bass');
    assert.equal(soundFamily('Something', none), null);
});

test('read from the files, kept: a kit is drums, a pad is a pad, a file gone is none', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'families-'));
    try {
        const kit = path.join(dir, 'Rock Kit.vstpreset'), pad = path.join(dir, 'Warm Pad.vstpreset'), gone = path.join(dir, 'Gone Kit.vstpreset');
        fs.writeFileSync(kit, 'not a preset');
        fs.writeFileSync(pad, 'not a preset');
        const sounds = [{ name: 'Rock Kit', file: kit }, { name: 'Warm Pad', file: pad }, { name: 'Gone Kit', file: gone }];
        const f = new SoundFamilies(path.join(dir, 'known.json'));
        assert.deepEqual([...await f.drumFiles(sounds)], [kit]);
        assert.deepEqual([...(await f.families(sounds)).values()], ['drums', 'synthPad', null]);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
