import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import type { LinkSong } from '../src/lily.ts';
import { TICKS_PER_QUARTER, tempoMidi } from '../src/tempoMidi.ts';

const SONG: LinkSong = {
    Parts: [], Tempo: [{ Q: 0, Bpm: 100 }, { Q: 16, Bpm: 80 }], Meters: [{ Q: 0, Num: 3, Den: 4 }],
    Markers: [{ Q: 0, Name: 'A' }, { Q: 16, Name: 'B' }], End: 32, TempoKey: 'k', Mix: [], Error: null,
};

/** The events of a format-0 file: [tick, meta type, data]. */
function read(b: Uint8Array): [number, number, number[]][] {
    assert.equal(Buffer.from(b.slice(0, 4)).toString(), 'MThd');
    assert.equal((b[12] << 8) | b[13], TICKS_PER_QUARTER);
    let i = 22, tick = 0;
    const out: [number, number, number[]][] = [];
    const vl = () => { let n = 0; for (;;) { const c = b[i++]; n = (n << 7) | (c & 0x7f); if (!(c & 0x80)) return n; } };
    while (i < b.length) {
        tick += vl();
        assert.equal(b[i++], 0xff);
        const type = b[i++], len = vl();
        out.push([tick, type, [...b.slice(i, i + len)]]);
        i += len;
    }
    return out;
}

describe('the tempo map as a MIDI file (for a DAW with no script)', () => {
    it('has the meter, the tempos and the markers at their quarters, and ends at the end', () => {
        const ev = read(tempoMidi(SONG));
        assert.deepEqual(ev[0], [0, 0x58, [3, 2, 24, 8]]);
        assert.deepEqual(ev[1], [0, 0x51, [0x09, 0x27, 0xc0]]);                 // 600000 µs: 100 bpm
        assert.deepEqual(ev[2], [0, 0x06, [...Buffer.from('A')]]);
        assert.deepEqual(ev[3], [16 * 480, 0x51, [0x0b, 0x71, 0xb0]]);          // 750000 µs: 80 bpm
        assert.deepEqual(ev[4], [16 * 480, 0x06, [...Buffer.from('B')]]);
        assert.deepEqual(ev[5], [32 * 480, 0x2f, []]);
    });
});
