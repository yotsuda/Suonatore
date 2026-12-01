import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import type { LinkSong } from '../src/lily.ts';
import { TempoWarning, barAt, tempoDifference } from '../src/tempoCheck.ts';

const SONG: LinkSong = {
    Parts: [],
    Tempo: [{ Q: 0, Bpm: 120 }, { Q: 3, Bpm: 80 }, { Q: 4, Bpm: 120 }, { Q: 8, Bpm: 90.00009 }],
    Meters: [{ Q: 0, Num: 4, Den: 4 }, { Q: 8, Num: 3, Den: 4 }, { Q: 14, Num: 6, Den: 8 }],
    Markers: [], End: 20, TempoKey: 'k', Mix: [], Error: null,
};
const at = (q: number, bpm: number, num = 4, den = 4) => ({ playing: true, q, bpm, num, den, at: 0, lead: 0 });

describe('the tempo check (Lily# docs/daw-link-design.md §7)', () => {
    it('says nothing while the DAW plays as the score has it', () => {
        for (const [q, bpm, n, d] of [[0, 120, 4, 4], [3.5, 80, 4, 4], [5, 120, 4, 4], [9, 90, 3, 4], [15, 90, 6, 8]] as const) {
            assert.equal(tempoDifference(SONG, at(q, bpm, n, d)), null, `q ${q}`);
        }
    });

    it('lets a block just before a change already have the new tempo', () => {
        assert.equal(tempoDifference(SONG, at(2.98, 80)), null);
        assert.equal(tempoDifference(SONG, at(3.02, 120)), null);
    });

    it('says the bar and both tempos, or both meters, when they differ', () => {
        assert.equal(tempoDifference(SONG, at(5, 100)), 'bar 2: the DAW plays 100 bpm, the score says 120');
        assert.equal(tempoDifference(SONG, at(9, 90, 4, 4)), 'bar 3: the DAW counts 4/4, the score 3/4');
    });

    it('says nothing when stopped, or past the end', () => {
        assert.equal(tempoDifference(SONG, { ...at(5, 100), playing: false }), null);
        assert.equal(tempoDifference(SONG, at(30, 100)), null);
    });

    it('keeps the warning while the DAW plays where the two agree; lets it go when that bar agrees, or on a set-up', () => {
        const w = new TempoWarning();
        w.check('bar 5: …', 5, true);
        assert.equal(w.shown, null, 'once is not yet');
        w.check('bar 5: the DAW plays 100 bpm, the score says 80', 5, true);
        assert.deepEqual(w.shown, { bar: 5, text: 'bar 5: the DAW plays 100 bpm, the score says 80' });
        w.check(null, 1, true);                     // section A, where they agree (owner's report)
        w.check(null, 2, true);
        w.check(null, 5, false);                    // stopped at bar 5: says nothing
        assert.equal((w.shown as { bar: number } | null)?.bar, 5);
        w.check(null, 5, true);                     // bar 5 plays and agrees: put right
        assert.equal(w.shown, null);
        w.check('x', 6, true); w.check('x', 6, true);
        w.reset();
        assert.equal(w.shown, null);
        w.check('x', 6, true);
        assert.equal(w.shown, null, 'a set-up starts the count again');
    });

    it('counts bars by the meters', () => {
        assert.equal(barAt(SONG, 0), 1);
        assert.equal(barAt(SONG, 7.9), 2);
        assert.equal(barAt(SONG, 8), 3);
        assert.equal(barAt(SONG, 11), 4);
        assert.equal(barAt(SONG, 14), 5);
        assert.equal(barAt(SONG, 17), 6);
    });
});
