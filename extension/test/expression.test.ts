// A part's expression map played (docs/expression-design.md): the MIDI that calls a sound up where it changes, the dynamics' points.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { expressionOf, SWITCH_LEAD } from '../src/expression.ts';
import type { LinkNote, LinkPart } from '../src/lily.ts';

const note = (Q: number, Slot: number | null, Key = 60, Ch = 0): LinkNote => ({ Q, Len: 1, Key, Vel: 80, Ch, Bend: 0, Sung: false, Slot });
const part = (notes: LinkNote[], over: Partial<LinkPart> = {}): LinkPart => ({
    Name: 'vn', Channel: 0, Program: 40, Sung: false, InScore: true, Muted: false, Notes: notes, Pedals: [], Sound: 'HALion Sonic/Solo Violin',
    Expression: {
        Problem: null,
        Target: 'HALion Sonic/Solo Violin', Dynamics: 'cc 11', Slots: [
            { Name: 'natural', Actions: [[0x90, 24, 100]], Channel: null },
            { Name: 'legato', Actions: [[0x90, 25, 100]], Channel: null },
            { Name: 'pizz + conSord', Actions: [[0x90, 26, 120], [0xB0, 32, 40]], Channel: 2 },
            { Name: '"Leg Agile"', Actions: [[0xC0, 5, 0]], Channel: null },
        ],
    },
    Dynamics: [{ Q: 0, Level: 49 }, { Q: 4, Level: 96 }], ...over,
});

test('a sound is called up just before the note where it changes, and not again while it stays', () => {
    const notes = [note(0, 1), note(1, 1), note(2, 2, 60, 2), note(3, 2, 60, 2), note(4, 0), note(5, 3)];
    const { switches } = expressionOf(part(notes), notes);
    assert.deepEqual(switches, [
        [0, [[0x90, 25, 100]]],
        // On the sound's channel (3: 2 counted from 0): a keyswitch and a controller.
        [2 - SWITCH_LEAD, [[0x92, 26, 120], [0xB2, 32, 40]]],
        [4 - SWITCH_LEAD, [[0x90, 24, 100]]],
        [5 - SWITCH_LEAD, [[0xC0, 5, 0]]],
    ]);
});

test('a chord plays one sound, and a change never goes before the note before it', () => {
    const notes = [note(0, 0, 60), note(0, 1, 64), note(1, 0), note(1.005, 1)];
    const { switches } = expressionOf(part(notes), notes);
    assert.deepEqual(switches.map(s => s[0]), [0, 1]);
});

test('the dynamics go on the map\'s controller; velocity alone sends none, and no map nothing', () => {
    const notes = [note(0, 0)];
    assert.deepEqual(expressionOf(part(notes), notes).ccs, [[0, 11, 49], [4 - SWITCH_LEAD, 11, 96]]);
    assert.deepEqual(expressionOf(part(notes, { Expression: { Target: 'X', Dynamics: 'velocity', Slots: [], Problem: null } }), notes).ccs, []);
    assert.deepEqual(expressionOf(part(notes, { Expression: null }), notes), { switches: [], ccs: [] });
    // A note no sound fits calls none up.
    const odd = [note(0, null)];
    assert.deepEqual(expressionOf(part(odd), odd).switches, []);
});
