// A part's `sound "PLUGIN/SOUND"` (src/sounds.ts): read, written, stepped.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseSound, partHeaders, soundEdit, soundRemoval, soundValue, stepIndex } from '../src/sounds.ts';

const apply = (text: string, e: { start: number; end: number; newText: string } | null) => e ? text.slice(0, e.start) + e.newText + text.slice(e.end) : text;

test('the value: the plugin, then the sound after the first slash', () => {
    assert.deepEqual(parseSound('HALion Sonic/Solo Violin'), { plugin: 'HALion Sonic', preset: 'Solo Violin' });
    assert.deepEqual(parseSound('Omnivocal'), { plugin: 'Omnivocal', preset: '' });
    assert.deepEqual(parseSound('Kontakt/Strings/Legato'), { plugin: 'Kontakt', preset: 'Strings/Legato' });
    assert.equal(soundValue('Omnivocal', ''), 'Omnivocal');
    assert.equal(soundValue('HALion Sonic', 'Pad'), 'HALion Sonic/Pad');
});

test('the headers and their sounds, past strings and comments', () => {
    const text = 'part a { clef treble  sound "HALion Sonic/Pad" }\n// part x { }\npart b "Bass {1}" {\n  instrument bass\n}\nstrokes r { }\nsection A { a { c4 } }\n';
    const h = partHeaders(text);
    assert.deepEqual(h.map(x => x.part), ['a', 'b', 'r']);
    assert.equal(h[0].sound?.value, 'HALion Sonic/Pad');
    assert.equal(text.slice(h[0].sound!.start, h[0].sound!.end), '"HALion Sonic/Pad"');
    assert.equal(h[1].sound, null);
    assert.equal(text[h[1].close], '}');
});

test('a part with its short name too is read (2026-12-13: `part gtr "Guitar" "Gtr." { … sound … }` was not, and Play stayed on the sound font)', () => {
    const text = 'part gtr "Guitar" "Gtr." { instrument guitar sound "HALion Sonic/Clean Strat Guitar" }\npart kit "Drums" "Dr." { clef percussion sound "Groove Agent SE/Pop Kit" }\n';
    const h = partHeaders(text);
    assert.deepEqual(h.map(x => x.part), ['gtr', 'kit']);
    assert.equal(h[0].sound?.value, 'HALion Sonic/Clean Strat Guitar');
    assert.equal(h[1].sound?.value, 'Groove Agent SE/Pop Kit');
    assert.equal(apply(text, soundEdit(text, 'gtr', 'HALion Sonic/Chorus Electric Guitar')).split('\n')[0],
        'part gtr "Guitar" "Gtr." { instrument guitar sound "HALion Sonic/Chorus Electric Guitar" }');
});

test('a sound in a comment is none (owner\'s report 2026-12-02: the lens lost), nor a commented clef; written below it', () => {
    const text = 'part kit {\n  clef percussion\n//  sound "HALion Sonic"\n}\npart b { /* sound "X" } */ clef bass // clef percussion\n}\n';
    const h = partHeaders(text);
    assert.deepEqual(h.map(x => x.part), ['kit', 'b']);
    assert.equal(h[0].sound, null);
    assert.equal(h[1].sound, null);
    assert.equal(text[h[1].close], '}');
    assert.match(h[0].code, /clef percussion/);
    assert.doesNotMatch(h[1].code, /percussion/);
    assert.equal(apply(text, soundEdit(text, 'kit', 'Groove Agent SE')).split('\n').slice(0, 5).join('\n'),
        'part kit {\n  clef percussion\n//  sound "HALion Sonic"\n  sound "Groove Agent SE"\n}');
});

test('written: the string replaced, else the property added where the header puts its properties', () => {
    assert.equal(apply('part a { clef treble  sound "X/1" }\n', soundEdit('part a { clef treble  sound "X/1" }\n', 'a', 'X/2')), 'part a { clef treble  sound "X/2" }\n');
    assert.equal(apply('part a { clef treble }\n', soundEdit('part a { clef treble }\n', 'a', 'HALion Sonic')), 'part a { clef treble  sound "HALion Sonic" }\n');
    assert.equal(apply('part a { }\n', soundEdit('part a { }\n', 'a', 'Omnivocal')), 'part a { sound "Omnivocal" }\n');
    assert.equal(apply('part a {\n    instrument violin\n}\n', soundEdit('part a {\n    instrument violin\n}\n', 'a', 'H/V')), 'part a {\n    instrument violin\n    sound "H/V"\n}\n');
    assert.equal(soundEdit('part a { }\n', 'b', 'X'), null);
    // A name with a quote in it is quoted as the language reads it.
    assert.equal(apply('part a { }\n', soundEdit('part a { }\n', 'a', 'X/"Big" Pad')), 'part a { sound "X/\\"Big\\" Pad" }\n');
});

test('a chord row\'s block is its header, NAME (chords) — one per row, the one with the sound; written at its head', () => {
    const text = 'chords prog { midiInstrument "string ensemble 1" }\nsection A {\n  chords prog { C G }\n  chords alt { sound "H/Pad"  Am }\n}\nchords alt { F }\n';
    const h = partHeaders(text);
    assert.deepEqual(h.map(x => x.part), ['prog (chords)', 'alt (chords)']);
    assert.equal(h[0].sound, null);
    assert.equal(h[0].start, 0);
    assert.equal(h[1].sound?.value, 'H/Pad');
    assert.equal(apply(text, soundEdit(text, 'alt (chords)', 'H/Keys')).split('\n')[3], '  chords alt { sound "H/Keys"  Am }');
    // (before its chord symbols: at the head, not before its `}`)
    assert.equal(apply('chords p { C G }\n', soundEdit('chords p { C G }\n', 'p (chords)', 'H')), 'chords p { sound "H"  C G }\n');
    assert.equal(apply('chords p {\r\n  C G\r\n}\r\n', soundEdit('chords p {\r\n  C G\r\n}\r\n', 'p (chords)', 'H')), 'chords p {\r\n  sound "H"\r\n  C G\r\n}\r\n');
    assert.equal(apply('chords p { }\n', soundEdit('chords p { }\n', 'p (chords)', 'H')), 'chords p { sound "H" }\n');
    assert.equal(apply('chords p { sound "H"  C }\n', soundRemoval('chords p { sound "H"  C }\n', 'p (chords)')), 'chords p {  C }\n');
});

test('a header with a `sound "` left open is still one (Lily#\'s request 13: no completion in `sound "|`), and has no sound', () => {
    for (const text of ['part p { clef treble  sound " }\npart q { sound "X" }\n', 'part p {\n  clef treble\n  sound "\n}\npart q { sound "X" }\n', 'chords prog { sound " }\npart q { sound "X" }\n']) {
        const h = partHeaders(text);
        assert.deepEqual(h.map(x => x.part), [text.startsWith('chords') ? 'prog (chords)' : 'p', 'q'], text);
        assert.equal(h[0].sound, null, text);
        assert.equal(text[h[0].close], '}', text);
        assert.equal(h[1].sound?.value, 'X', text);
    }
});

test('taken away: the word and its value, and the line it stood alone on', () => {
    assert.equal(apply('part a { clef treble  sound "X/1" }\n', soundRemoval('part a { clef treble  sound "X/1" }\n', 'a')), 'part a { clef treble }\n');
    assert.equal(apply('part a {\n  clef bass\n  sound "X"\n}\n', soundRemoval('part a {\n  clef bass\n  sound "X"\n}\n', 'a')), 'part a {\n  clef bass\n}\n');
    assert.equal(soundRemoval('part a { }\n', 'a'), null);
});

test('the step: Up to the one before, a sound or eight at a time, stopping at the ends', () => {
    const names = Array.from({ length: 20 }, (_, i) => `S${String(i).padStart(2, '0')}`);
    assert.equal(stepIndex(names, 'S05', 1, true), 4);
    assert.equal(stepIndex(names, 'S05', -1, true), 6);
    assert.equal(stepIndex(names, 's05', -1, true), 6);   // (the case as written aside)
    assert.equal(stepIndex(names, 'S00', 1, true), null);
    assert.equal(stepIndex(names, 'S19', -1, true), null);
    assert.equal(stepIndex(names, 'S10', -1, false), 18);
    assert.equal(stepIndex(names, 'S15', -1, false), 19);   // (to the end, then no further)
    assert.equal(stepIndex(names, 'S19', -1, false), null);
    // None yet (the plugin alone) or one not there: in from the end it moves from.
    assert.equal(stepIndex(names, '', -1, true), 0);
    assert.equal(stepIndex(names, 'gone', 1, true), 19);
    assert.equal(stepIndex([], '', 1, true), null);
});
