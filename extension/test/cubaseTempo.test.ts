import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import type { LinkSong } from '../src/lily.ts';
import { cubaseTempoTrack } from '../src/cubaseTempo.ts';

const SONG: LinkSong = {
    Parts: [], Tempo: [{ Q: 0, Bpm: 115.00003 }, { Q: 16, Bpm: 109.00015 }, { Q: 28, Bpm: 72.666763 }, { Q: 32, Bpm: 109.00015 }],
    Meters: [{ Q: 0, Num: 4, Den: 4 }, { Q: 32, Num: 3, Den: 4 }], Markers: [], End: 44, TempoKey: 'k', Mix: [], Error: null,
};

describe('the tempo map as Cubase\'s tempo track file (.smt, Cubase Pro)', () => {
    const xml = cubaseTempoTrack(SONG);
    it('has the tempos at their PPQ, as the file Cubase exported (480 to the quarter)', () => {
        const events = [...xml.matchAll(/<obj class="MTempoEvent" ID="\d+">\s*<float name="BPM" value="([\d.]+)"\/>\s*<float name="PPQ" value="([\d.]+)"\/>/g)].map(m => [Number(m[1]), Number(m[2])]);
        assert.deepEqual(events, [[115.00003, 0], [109.00015, 7680], [72.666763, 13440], [109.00015, 15360]]);
        assert.match(xml, /^<\?xml version="1\.0" encoding="utf-8"\?>\n<MasterTrack>\n   <rootObjects>\n      <root name="Tempo Track" ID="(\d+)"\/>\n      <root name="Signature Track" ID="(\d+)"\/>/);
        assert.match(xml, /<float name="RehearsalTempo" value="115\.00003"\/>/);
    });
    it('has the meters at their bars', () => {
        const meters = [...xml.matchAll(/<int name="Bar" value="(\d+)"\/>\s*<int name="Numerator" value="(\d+)"\/>\s*<int name="Denominator" value="(\d+)"\/>[\s\S]*?<int name="Position" value="(\d+)"\/>/g)].map(m => m.slice(1).map(Number));
        assert.deepEqual(meters, [[0, 4, 4, 0], [8, 3, 4, 15360]]);
    });
    it('names each object by an id of its own, the roots by theirs', () => {
        const ids = [...xml.matchAll(/<obj class="\w+" ID="(\d+)">/g)].map(m => m[1]);
        assert.equal(new Set(ids).size, ids.length);
        const roots = [...xml.matchAll(/<root name="[^"]+" ID="(\d+)"\/>/g)].map(m => m[1]);
        assert.ok(roots.every(r => ids.includes(r)));
    });
});
