// The sound's name read from an instrument's state (src/stateName.ts), in the shape HALion Sonic's has.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deflateSync } from 'node:zlib';
import { soundNameOfState, soundOfState, stateNamesSounds } from '../src/stateName.ts';

const header = Buffer.from([0x00, 0x00, 0x00, 0x38, 0x03, 0x00, 0x00, 0x20, 0x00, 0x00, 0x00, 0x7f, 0x01, 0xa5, 0x00, 0x00]);
const state = (...words: string[]) => Buffer.concat([header, deflateSync(Buffer.from(words.join('\u0000\u0004'), 'utf8'))]);

test('the preset a program came from names it', () => {
    assert.equal(soundNameOfState(state('name', 'Init', 'programs', 'name', '[GM 001] Acoustic Grand Piano',
        'vstsound:\\\\982796EF\\VST3 Presets\\Steinberg Media Technologies\\HALion Sonic\\Program\\[GM 001] Acoustic Grand Piano.vstpreset')), '[GM 001] Acoustic Grand Piano');
});

test('HALion Sonic\'s two shapes: a program chosen, and Init — whose empty name is not the key after it', () => {
    // (as the states read, 2026-12-01: owner's report — an Init closed wrote sound "HALion Sonic/attributes")
    const chosen = state('bank', 'uid', '$', 'e583', 'name', 'programs', '0', 'uid', '$', '1f26', 'name', '!', '[GM 001] Acoustic Grand Piano',
        'attributes', 'Category', 'Piano', 'path', 'vstsound:\\\\9827\\VST3 Presets\\Steinberg Media Technologies\\HALion Sonic\\Program\\[GM 001] Acoustic Grand Piano.vstpreset');
    const init = state('bank', 'uid', '$', 'e583', 'name', 'programs', '0', 'uid', '$', '5e87', 'name', 'attributes', 'Category', 'Empty', 'midiModules', '0', 'uid', '$', '38d7', 'name', 'Trigger');
    assert.deepEqual(soundOfState(chosen), { namesSounds: true, empty: false, name: '[GM 001] Acoustic Grand Piano' });
    assert.deepEqual(soundOfState(init), { namesSounds: true, empty: true, name: null });
});

test('a state of that shape names its sounds, even with none loaded; another does not', () => {
    assert.equal(stateNamesSounds(state('name', 'Init', 'busses', 'name', 'Main', 'programs')), true);
    assert.equal(stateNamesSounds(Buffer.from('{"suonatore":1}')), false);
});

test('else the first program\'s own name; an empty one says nothing', () => {
    assert.equal(soundNameOfState(state('name', 'Init', 'programs', 'name', 'Warm Pad', 'name', 'Layer 1')), 'Warm Pad');
    assert.equal(soundNameOfState(state('name', 'Init', 'busses', 'name', 'Main', 'programs')), null);
    assert.equal(soundNameOfState(Buffer.from('{"suonatore":1}')), null);
    // A name in Japanese comes through as written.
    assert.equal(soundNameOfState(state('programs', 'name', '柔らかいピアノ')), '柔らかいピアノ');
});
