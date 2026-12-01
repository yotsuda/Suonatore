// The host's side in the extension (src/host.ts): the rig's folder, the song as the host takes it, the lines.
import assert from 'node:assert/strict';
import * as path from 'node:path';
import { test } from 'node:test';
import { Lines, rigFolder, songMessage } from '../src/host.ts';
import type { LinkSong } from '../src/lily.ts';

test('the rig is <name>.suonatore beside the .lys', () => {
    assert.equal(rigFolder(path.join('C:', 'songs', 'book.lys')), path.join('C:', 'songs', 'book.suonatore'));
});

test('the song as the host takes it: the map, the end, the parts and their mutes', () => {
    const song: LinkSong = {
        Parts: [
            { Name: 'melody', Channel: 0, Program: 0, Sung: false, InScore: true, Muted: false, Notes: [], Pedals: [] },
            { Name: 'extra', Channel: 1, Program: 0, Sung: false, InScore: false, Muted: true, Notes: [], Pedals: [] },
        ],
        Tempo: [{ Q: 0, Bpm: 120 }, { Q: 8, Bpm: 90 }], Meters: [{ Q: 0, Num: 3, Den: 4 }], Markers: [], End: 16, TempoKey: 'k', Error: null,
    };
    assert.deepEqual(songMessage(song), {
        tempo: [[0, 120], [8, 90]], meters: [[0, 3, 4]], end: 16,
        parts: [{ name: 'melody', muted: false }, { name: 'extra', muted: true }],
    });
});

test('lines come whole, however the bytes are cut', () => {
    const l = new Lines();
    assert.deepEqual(l.push('{"a":1}\r\n{"b"'), ['{"a":1}']);
    assert.deepEqual(l.push(':2}\n\n{"c":3}\n'), ['{"b":2}', '{"c":3}']);
    assert.deepEqual(l.push(''), []);
});
