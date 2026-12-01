import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { LinkSong } from '../src/lily.ts';
import { DEFAULT_PORT, barsBeats, bridgeScript, bridgeFile, installBridge, playMessages, setTime } from '../src/cubaseBridge.ts';
import { hexLine } from '../src/midiOut.ts';

const song = (meters: LinkSong['Meters']): LinkSong => ({ Parts: [], Tempo: [{ Q: 0, Bpm: 112 }], Meters: meters, Markers: [], End: 32, TempoKey: '', Mix: [], Error: null });

describe('the preview\'s Play in Cubase, through our MIDI Remote script', () => {
    it('writes a quarter as Cubase\'s Bars+Beats display does', () => {
        const four = song([{ Q: 0, Num: 4, Den: 4 }]);
        assert.equal(barsBeats(four, 0), '1. 1. 1.   0');
        assert.equal(barsBeats(four, 16), '5. 1. 1.   0');      // (tried in Cubase Pro 16: the cursor went to bar 5)
        assert.equal(barsBeats(four, 17.25), '5. 2. 2.   0');
        assert.equal(barsBeats(four, 17.3125), '5. 2. 2.  30');
        // A pickup of one beat (a short bar of its own), then 4/4: q 1 is bar 2.
        const pickup = song([{ Q: 0, Num: 1, Den: 4 }, { Q: 1, Num: 4, Den: 4 }]);
        assert.equal(barsBeats(pickup, 1), '2. 1. 1.   0');
        assert.equal(barsBeats(pickup, 9), '4. 1. 1.   0');
        // 6/8: the beats are eighths.
        const six = song([{ Q: 0, Num: 6, Den: 8 }]);
        assert.equal(barsBeats(six, 3.5), '2. 2. 1.   0');
    });

    it('plays from A — the cycle A..B and on with the loop button, else off — and sets the cycle alone when the loop button turns', () => {
        const four = song([{ Q: 0, Num: 4, Den: 4 }]);
        const round = playMessages(four, 8, 16, true).map(hexLine);
        assert.deepEqual(round, [
            hexLine(setTime(2, '3. 1. 1.   0')), hexLine(setTime(3, '5. 1. 1.   0')), 'bf 16 7f',
            hexLine(setTime(1, '3. 1. 1.   0')), 'bf 14 7f', 'bf 14 00',
        ]);
        assert.deepEqual(playMessages(four, 8, 16, false).map(hexLine).slice(0, 1), ['bf 16 00']);
        assert.deepEqual(playMessages(four, 8, 16, true, false).map(hexLine), [hexLine(setTime(2, '3. 1. 1.   0')), hexLine(setTime(3, '5. 1. 1.   0')), 'bf 16 7f']);
        assert.equal(hexLine(setTime(1, '5. 1. 1.   0')), 'f0 7d 53 01 00 35 2e 20 31 2e 20 31 2e 20 20 20 30 f7');
    });

    it('puts the script where Cubase looks for a user\'s, once', () => {
        const docs = fs.mkdtempSync(path.join(os.tmpdir(), 'suonatore-docs-'));
        assert.equal(installBridge(docs), true);
        assert.equal(fs.readFileSync(bridgeFile(docs), 'utf8'), bridgeScript(DEFAULT_PORT));
        assert.match(bridgeFile(docs), /Steinberg[\\/]Cubase[\\/]MIDI Remote[\\/]Driver Scripts[\\/]Local[\\/]Suonatore[\\/]Bridge[\\/]Suonatore_Bridge\.js$/);
        assert.equal(installBridge(docs), false);
        // A port of its own (owner's request 2026-11-30: "loopMIDI" took any loopMIDI port), another when set.
        assert.match(bridgeScript(DEFAULT_PORT), /expectInputNameContains\("Suonatore"\)\s*\.expectOutputNameContains\("Suonatore"\)/);
        assert.equal(installBridge(docs, 'Bridge "A"'), true);
        assert.match(fs.readFileSync(bridgeFile(docs), 'utf8'), /expectInputNameContains\("Bridge \\"A\\""\)/);
        assert.match(bridgeScript(DEFAULT_PORT), /bindToControlChange\(15, cc\)[\s\S]*button\(0, 20\)[\s\S]*button\(1, 21\)[\s\S]*button\(2, 22\)/);
        fs.rmSync(docs, { recursive: true, force: true });
    });
});
