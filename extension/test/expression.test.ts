// A part's expression map played (docs/expression-design.md): a keyswitch where the technique changes, the dynamics' points.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { expressionOf, SWITCH_LEAD } from '../src/expression.ts';
import type { LinkNote, LinkPart } from '../src/lily.ts';

const note = (Q: number, Art: string | null, Key = 60): LinkNote => ({ Q, Len: 1, Key, Vel: 80, Ch: 0, Bend: 0, Art });
const part = (notes: LinkNote[], over: Partial<LinkPart> = {}): LinkPart => ({
    Name: 'vn', Channel: 0, Program: 40, Sung: false, InScore: true, Muted: false, Notes: notes, Pedals: [],
    Expression: { Target: 'HALion Sonic/Solo Violin', Dynamics: 'cc 11', Keys: { natural: 24, legato: 25, staccato: 26 } },
    Dynamics: [{ Q: 0, Level: 49 }, { Q: 4, Level: 96 }], ...over,
});

test('a keyswitch is struck just before the note where the technique changes, and not again while it stays', () => {
    const notes = [note(0, 'legato'), note(1, 'legato'), note(2, 'staccato'), note(3, 'staccato'), note(4, 'natural')];
    const { switches } = expressionOf(part(notes), notes);
    assert.deepEqual(switches, [[0, 25], [2 - SWITCH_LEAD, 26], [4 - SWITCH_LEAD, 24]]);
});

test('a chord plays one technique, and a keyswitch never goes before the note before it', () => {
    const notes = [note(0, 'natural', 60), note(0, 'staccato', 64), note(1, 'natural'), note(1.005, 'staccato')];
    const { switches } = expressionOf(part(notes), notes);
    assert.deepEqual(switches, [[0, 24], [1, 26]]);
});

test('the dynamics go on the map\'s controller; velocity alone sends none, and no map nothing', () => {
    const notes = [note(0, 'natural')];
    assert.deepEqual(expressionOf(part(notes), notes).ccs, [[0, 11, 49], [4 - SWITCH_LEAD, 11, 96]]);
    assert.deepEqual(expressionOf(part(notes, { Expression: { Target: 'X', Dynamics: 'velocity', Keys: {} } }), notes).ccs, []);
    assert.deepEqual(expressionOf(part(notes, { Expression: null }), notes), { switches: [], ccs: [] });
    // A technique the map has no keyswitch for strikes none.
    const odd = [note(0, 'tremolo')];
    assert.deepEqual(expressionOf(part(odd), odd).switches, []);
});
