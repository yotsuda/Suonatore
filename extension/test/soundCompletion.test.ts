// The sounds at hand inside `sound "…"` (owner's request 2026-12-01): each instrument, then its saved sounds; drums for drum parts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isDrumHeader, soundChoices, soundValueAt } from '../src/soundCompletion.ts';

const saved = new Map([
    ['halion sonic', [{ name: 'Solo Violin', file: 'C:\\VST3 Presets\\Steinberg Media Technologies\\HALion Sonic\\Solo Violin.vstpreset' },
        { name: 'Pad', file: 'C:\\VST3 Presets\\Steinberg Media Technologies\\HALion Sonic\\Heard\\Pad.vstpreset' }]],
    ['groove agent se', [{ name: 'Brush Kit', file: 'C:\\x\\Brush Kit.vstpreset' }]],
]);
const instruments = [{ name: 'HALion Sonic', drum: false }, { name: 'Groove Agent SE', drum: true }];

test('each instrument, then its saved sounds; a drum instrument for a drum part alone', () => {
    assert.deepEqual(soundChoices(instruments, saved, false).map(c => [c.value, c.detail]), [
        ['HALion Sonic', 'instrument — its sound chosen in its window'],
        ['HALion Sonic/Solo Violin', 'saved sound'],
        ['HALion Sonic/Pad', 'heard in its window'],
    ]);
});

test('a drum part: percussion alone — the drum instruments first, then the others\' kits (owner\'s request 2026-12-02)', () => {
    const withKit = new Map([...saved, ['halion sonic', [...saved.get('halion sonic')!, { name: 'Jazz Kit', file: 'C:\\x\\Jazz Kit.vstpreset' }]]]);
    assert.deepEqual(soundChoices(instruments, withKit, true, new Set(['C:\\x\\Jazz Kit.vstpreset'])).map(c => c.value),
        ['Groove Agent SE', 'Groove Agent SE/Brush Kit', 'HALion Sonic/Jazz Kit']);
    assert.deepEqual(soundChoices(instruments, saved, true).map(c => c.value), ['Groove Agent SE', 'Groove Agent SE/Brush Kit']);   // (no kit: not offered)
    // …and any other part: no kit
    assert.deepEqual(soundChoices(instruments, withKit, false, new Set(['C:\\x\\Jazz Kit.vstpreset'])).map(c => c.value),
        ['HALion Sonic', 'HALion Sonic/Solo Violin', 'HALion Sonic/Pad']);
});

test('another part: its family\'s sounds alone, with those that say nothing; all for an instrument with none (owner\'s request 2026-12-04)', () => {
    const files = { violin: 'C:\\VST3 Presets\\Steinberg Media Technologies\\HALion Sonic\\Solo Violin.vstpreset', pad: 'C:\\VST3 Presets\\Steinberg Media Technologies\\HALion Sonic\\Heard\\Pad.vstpreset' };
    const withBass = new Map([...saved, ['halion sonic', [...saved.get('halion sonic')!, { name: 'Finger Bass', file: 'C:\\x\\Finger Bass.vstpreset' }, { name: 'Odd', file: 'C:\\x\\Odd.vstpreset' }]]]);
    const of = new Map<string, 'strings' | 'synthPad' | 'bass' | null>([[files.violin, 'strings'], [files.pad, 'synthPad'], ['C:\\x\\Finger Bass.vstpreset', 'bass'], ['C:\\x\\Odd.vstpreset', null]]);
    assert.deepEqual(soundChoices(instruments, withBass, false, new Set(), { want: 'bass', of }).map(c => c.value),
        ['HALion Sonic', 'HALion Sonic/Finger Bass', 'HALion Sonic/Odd']);
    assert.deepEqual(soundChoices(instruments, withBass, false, new Set(), { want: 'brass', of }).map(c => c.value),
        ['HALion Sonic', 'HALion Sonic/Solo Violin', 'HALion Sonic/Pad', 'HALion Sonic/Finger Bass', 'HALion Sonic/Odd']);
});

test('the caret inside a sound\'s quotes: where the value starts, and its closing quote', () => {
    const text = 'part vn { clef treble  sound "HAL" }\n';
    const caret = text.indexOf('HAL') + 3;
    assert.deepEqual(soundValueAt(text, caret), { start: text.indexOf('HAL'), close: caret, quoted: true });
    assert.deepEqual(soundValueAt('part vn { sound "', 17), { start: 17, close: null, quoted: true });
    assert.equal(soundValueAt('title "sound', 12), null);
    assert.equal(soundValueAt('part vn { clef treble ', 22), null);
});

test('an expression map\'s target: the same names, at the head of a line (owner\'s request 2026-12-02)', () => {
    assert.deepEqual(soundValueAt('expression ', 11, 'expression'), { start: 11, close: null, quoted: false });
    assert.deepEqual(soundValueAt('x\nexpression "HAL" {', 16, 'expression'), { start: 14, close: 17, quoted: true });
    assert.equal(soundValueAt('part vn { expression ', 21, 'expression'), null);   // (not a top-level item)
    assert.equal(soundValueAt('expression ', 11), null);                            // (not a sound)
    const known = [{ name: 'HALion Sonic', drum: false }, { name: 'Groove Agent SE', drum: true }];
    assert.deepEqual(soundChoices(known, new Map(), null).map(c => c.value), ['HALion Sonic', 'Groove Agent SE']);   // every one, as found
    assert.deepEqual(soundChoices(known, new Map(), false).map(c => c.value), ['HALion Sonic']);
});

test('after `sound ` with no quote yet: the choices too, written with their quotes (owner\'s request 2026-12-01)', () => {
    assert.deepEqual(soundValueAt('part vn {\n  sound ', 18), { start: 18, close: null, quoted: false });
    assert.deepEqual(soundValueAt('part vn {\n  sound HAL', 21), { start: 18, close: null, quoted: false });
    assert.equal(soundValueAt('part vn {\n  sound', 17), null);           // (the word itself: Lily#'s keyword completion)
    assert.equal(soundValueAt('part vn {\n  sounds ', 19), null);
});

test('a drum part: clef percussion, or the kit\'s channel', () => {
    assert.equal(isDrumHeader('part dr { clef percussion  sound "'), true);
    assert.equal(isDrumHeader('part dr { midiChannel 10 }'), true);
    assert.equal(isDrumHeader('part vn { clef treble }'), false);
});
