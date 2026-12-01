// What is heard as a sound is chosen (src/audition.ts): the kind from what the sound says, the notes for the kind.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { auditionNotes, later, soundKind } from '../src/audition.ts';

const attrs = (category: string | null, subCategory: string | null, character: string | null, gm: number | null) => ({ category, subCategory, character, gmProgram: gm });

test('the kind from the owner\'s sounds\' attributes (as HALion Sonic and Groove Agent SE say them)', () => {
    assert.equal(soundKind('Acid Junkies', attrs('Bass', 'Synth Bass', 'Mono|Single|Electric|Analog|Clean', null)), 'bass');
    assert.equal(soundKind('[GM 040] Synth Bass 2', attrs('Bass', 'Synth Bass', 'Single|Analog|Clean', 39)), 'bass');
    assert.equal(soundKind('[GM 001] Acoustic Grand Piano', attrs('Piano', 'A. Piano', 'Single|Acoustic|Clean', 0)), 'keys');
    assert.equal(soundKind('Glass Tines', attrs('Keyboard', 'E. Piano', 'Single|Electric|Clean', null)), 'keys');
    assert.equal(soundKind('Alien Piano', attrs('Synth Comp', 'Digital', 'Single|Electric|Distorted', null)), 'keys');
    assert.equal(soundKind('Brush Kit CD', attrs('Drum&Perc', 'Drumset', null, null)), 'drums');
});

test('guitars: distorted by its number, its character or its name; clean otherwise', () => {
    assert.equal(soundKind('[GM 030] Overdriven Guitar', attrs('Guitar/Plucked', 'E. Guitar', null, 29)), 'distortedGuitar');
    assert.equal(soundKind('[GM 028] Electric Guitar (clean)', attrs('Guitar/Plucked', 'E. Guitar', 'Clean', 27)), 'guitar');
    assert.equal(soundKind('Stack Lead', attrs('Guitar/Plucked', 'E. Guitar', 'Electric|Distorted', null)), 'distortedGuitar');
    assert.equal(soundKind('Nylon Strings', attrs('Guitar/Plucked', 'A. Guitar', 'Acoustic|Clean', null)), 'guitar');
    // No attributes (another vendor's instrument): its name.
    assert.equal(soundKind('Crunch Gtr', null), 'distortedGuitar');
    assert.equal(soundKind('Jazz Guitar', null), 'guitar');
    assert.equal(soundKind('Finger Bass', null), 'bass');
    assert.equal(soundKind('Omnivocal', null), 'single');
    assert.equal(soundKind('Anything', null, true), 'drums');
});

test('the notes: low strings apart for a bass, a power chord, an open chord strummed, a groove for drums', () => {
    // (each let go before the next: a mono synth bass strikes every one anew)
    assert.deepEqual(auditionNotes('bass'), [[28, 0, 280], [33, 320, 280], [38, 640, 280], [43, 960, 280]]);
    assert.deepEqual(auditionNotes('distortedGuitar').map(n => n[0]), [40, 47, 52]);
    assert.ok(auditionNotes('distortedGuitar').every(n => n[1] === 0));
    const chord = auditionNotes('guitar');
    assert.deepEqual(chord.map(n => n[0]), [40, 47, 52, 56, 59, 64]);
    assert.ok(chord.every((n, i) => n[1] === i * 35 && n[1] + n[2] === 1600));   // (struck in turn, let go together)
    assert.ok(auditionNotes('drums').some(n => n[0] === 36) && auditionNotes('drums').some(n => n[0] === 38));
    assert.deepEqual(auditionNotes('single', 55), [[55, 0, 800]]);
    // After a load, all later by the same: the spacing kept.
    assert.deepEqual(later(auditionNotes('bass'), 300).map(n => n[1]), [300, 620, 940, 1260]);
});
