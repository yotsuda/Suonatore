// The sound's name read from an instrument's state (src/stateName.ts), in the shape HALion Sonic's has.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deflateSync } from 'node:zlib';
import { soundNameOfState, stateNamesSounds } from '../src/stateName.ts';

const header = Buffer.from([0x00, 0x00, 0x00, 0x38, 0x03, 0x00, 0x00, 0x20, 0x00, 0x00, 0x00, 0x7f, 0x01, 0xa5, 0x00, 0x00]);
const state = (...words: string[]) => Buffer.concat([header, deflateSync(Buffer.from(words.join('\u0000\u0004'), 'utf8'))]);

test('the preset a program came from names it', () => {
    assert.equal(soundNameOfState(state('name', 'Init', 'programs', 'name', '[GM 001] Acoustic Grand Piano',
        'vstsound:\\\\982796EF\\VST3 Presets\\Steinberg Media Technologies\\HALion Sonic\\Program\\[GM 001] Acoustic Grand Piano.vstpreset')), '[GM 001] Acoustic Grand Piano');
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
