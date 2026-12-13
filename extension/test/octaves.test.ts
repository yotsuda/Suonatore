// A sound's octave from what its keys sounded (src/octaves.ts) — the measurements as the host made them on the owner's PC,
// 2026-12-13 (HALion Sonic).
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { OctaveBook, octaveOff, octavesMoved, octavesOf, soundKey, type MeasuredKey } from '../src/octaves.ts';

test('of what is measured, a bass an octave low alone is moved; what is set by hand, as it is set', () => {
    assert.equal(octavesMoved({ octaves: 1, how: 'table' }, 'bass'), 1);
    assert.equal(octavesMoved({ octaves: 1, how: 'measured' }, 'bass'), 1);
    assert.equal(octavesMoved({ octaves: 2, how: 'table' }, 'bass'), 0);       // (a synth bass's sub-oscillator)
    assert.equal(octavesMoved({ octaves: 1, how: 'table' }, 'organ'), 0);      // (a 16' drawbar)
    assert.equal(octavesMoved({ octaves: 1, how: 'table' }, null), 0);
    assert.equal(octavesMoved({ octaves: null, how: 'table' }, 'bass'), 0);
    assert.equal(octavesMoved(undefined, 'bass'), 0);
    assert.equal(octavesMoved({ octaves: 1, how: 'set' }, 'organ'), 1);
    assert.equal(octavesMoved({ octaves: 0, how: 'set' }, 'bass'), 0);
    assert.equal(octaveOff(1), 'an octave low');
    assert.equal(octaveOff(-2), '2 octaves high');
});

test('a sound mapped an octave low is moved an octave up; one where it ought to be, not at all', () => {
    const fingeredMusicMan: MeasuredKey[] = [[36, 24.04, 0.28], [48, 36.06, 0.30], [60, 48.05, 0.35], [72, 60.04, 0.30], [84, 72.04, 0.11]];
    assert.equal(octavesOf(fingeredMusicMan), 1);
    const gm034: MeasuredKey[] = [[36, 35.99, 0.19], [48, 48.01, 0.17], [60, 60.00, 0.15], [72, 72.00, 0.15], [84, 84.00, 0.14]];
    assert.equal(octavesOf(gm034), 0);
    // An octave high: moved down.
    assert.equal(octavesOf([[48, 60.02, 0.2], [60, 72.01, 0.2]]), -1);
});

test('keys that did not sound are left out; two that agree are enough', () => {
    // (a flute's low key outside its zones)
    assert.equal(octavesOf([[36, null, 0], [48, null, 0], [60, 60.02, 0.15], [72, 72.0, 0.16], [84, 84.0, 0.14]]), 0);
    assert.equal(octavesOf([[36, null, 0], [48, null, 0], [60, 60.02, 0.15], [72, null, 0], [84, null, 0]]), null);
});

test('one key read an octave off among three that agree is let be; two that disagree are not', () => {
    // ([GM 089] Pad 1 (New Age): its C5 read at C4)
    assert.equal(octavesOf([[36, null, 0.18], [48, 48.17, 0.16], [60, 60.41, 0.19], [72, 60.19, 0.16], [84, 84.06, 0.15]]), 0);
    assert.equal(octavesOf([[48, 48.0, 0.2], [60, 48.0, 0.2]]), null);
});

test('a sound whose keys sound off an octave\'s step is not moved: no pitch to move by', () => {
    // ([GM 117] Taiko Drum: its keys a fourth apart; [GM 123] Seashore: no pitch at all)
    assert.equal(octavesOf([[36, 27.95, 0.11], [48, 33.98, 0.11], [60, 40.04, 0.11], [72, 45.93, 0.10], [84, 51.91, 0.09]]), null);
    assert.equal(octavesOf([[36, null, 0.06], [48, null, 0.06], [60, null, 0.06], [72, null, 0.06], [84, null, 0.07]]), null);
    // A detuned sound a quarter tone off is still at its octave.
    assert.equal(octavesOf([[48, 48.45, 0.2], [60, 59.6, 0.2]]), 0);
});

test('a sound is known by its library sound, else by its instrument and name', () => {
    assert.equal(soundKey('HALion Sonic', 'My Bass', '341B/Program/Fingered Music Man.vstpreset'), '341b/program/fingered music man.vstpreset');
    assert.equal(soundKey('Surge XT', 'Warm Bass', null), 'surge xt/warm bass');
});

test('what was set by hand stands over what was measured; both are kept for the next time', async () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'octaves-')), 'octaves.json');
    const book = new OctaveBook(file);
    assert.equal(await book.get('x/bass'), undefined);
    await book.set('x/bass', { octaves: 1, how: 'measured' });
    await book.set('x/bass', { octaves: 0, how: 'set' });
    const again = new OctaveBook(file);
    assert.deepEqual(await again.get('x/bass'), { octaves: 0, how: 'set' });
    assert.deepEqual(again.now('x/bass'), { octaves: 0, how: 'set' });
});
