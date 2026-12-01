import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { LinkSong } from '../src/lily.ts';
import { barOf, capture, captureEnd, captureFailure } from '../src/capture.ts';

const song: LinkSong = { Parts: [], Tempo: [{ Q: 0, Bpm: 120 }], Meters: [{ Q: 0, Num: 4, Den: 4 }], Markers: [], End: 32, TempoKey: '', Mix: [], Error: null };

/** A stand-in for Suonatore Capture: answers the request file as the plugin would, each status held a few polls (10 ms). */
function fakePlugin(folder: string, steps: object[]): () => void {
    let i = -1;
    const timer = setInterval(() => {
        const req = path.join(folder, 'request.json');
        if (!fs.existsSync(req)) { return; }
        const { id } = JSON.parse(fs.readFileSync(req, 'utf8'));
        if (i < 0 && !fs.existsSync(path.join(folder, `${id}.claim`))) { fs.writeFileSync(path.join(folder, `${id}.claim`), ''); i = 0; }
        if (i >= 0 && i < steps.length) { fs.writeFileSync(path.join(folder, `${id}.json`), JSON.stringify(steps[i++])); }
    }, 40);
    return () => clearInterval(timer);
}

describe('Cubase\'s sound for the MP4: Suonatore Capture asked by a file', () => {
    it('records bar 1 to the end and two seconds more, and says the bars as it goes', async () => {
        assert.equal(captureEnd(song), 36);
        assert.equal(barOf(song, 0), 1);
        assert.equal(barOf(song, 17.9), 5);
        const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'suonatore-capture-'));
        const done = fakePlugin(folder, [{ state: 'waiting', q: 0 }, { state: 'recording', q: 4 }, { state: 'recording', q: 16 }, { state: 'done', q: 36 }]);
        const calls: string[] = [];
        const said: string[] = [];
        await capture(song, 'x.wav', { play: () => calls.push('play'), stop: () => calls.push('stop'), folder, pollMs: 10 },
            text => said.push(text), new AbortController().signal);
        done();
        assert.deepEqual(calls, ['play', 'stop']);
        assert.ok(said.includes('recording Cubase, bar 5 of 8'));
        assert.deepEqual(fs.readdirSync(folder), []);   // (the request and the statuses taken away)
        fs.rmSync(folder, { recursive: true, force: true });
    });

    it('says why in words when Cubase is stopped or sent elsewhere, and when the effect is not there', async () => {
        assert.equal(captureFailure(song, { state: 'failed', q: 45.5, why: 'stopped' }), 'Cubase stopped at bar 12, before the end. Export again to record it from the start.');
        assert.match(captureFailure(song, { state: 'failed', q: 8, why: 'jumped' }), /^Cubase left its place at bar 3 \(the score, the ruler or Play was clicked/);
        const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'suonatore-capture-'));
        const done = fakePlugin(folder, [{ state: 'waiting', q: 0 }, { state: 'recording', q: 4 }, { state: 'failed', q: 8, why: 'jumped' }]);
        const calls: string[] = [];
        await assert.rejects(capture(song, 'x.wav', { play: () => calls.push('play'), stop: () => calls.push('stop'), folder, pollMs: 10 }, () => undefined, new AbortController().signal),
            /Cubase left its place at bar 3/);
        done();
        assert.deepEqual(calls, ['play', 'stop']);
        // No Suonatore Capture: nothing played, and what to do.
        await assert.rejects(capture(song, 'x.wav', { play: () => calls.push('play'), stop: () => calls.push('stop'), folder, pollMs: 10, answerMs: 50 }, () => undefined, new AbortController().signal),
            /Suonatore Capture is not on Cubase's output: in Cubase's MixConsole, put Suonatore Capture \(Analyzer\) in an insert of Stereo Out/);
        assert.deepEqual(calls, ['play', 'stop']);
        fs.rmSync(folder, { recursive: true, force: true });
    });

    it('cancelled (the notification\'s Cancel): the plugin told, Cubase stopped', async () => {
        const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'suonatore-capture-'));
        const done = fakePlugin(folder, [{ state: 'waiting', q: 0 }, { state: 'recording', q: 4 }, { state: 'recording', q: 5 }, { state: 'recording', q: 6 }]);
        const calls: string[] = [];
        const cancel = new AbortController();
        const running = capture(song, 'x.wav', { play: () => { calls.push('play'); setTimeout(() => cancel.abort(), 30); }, stop: () => calls.push('stop'), folder, pollMs: 10 }, () => undefined, cancel.signal);
        await assert.rejects(running, /cancelled/);
        done();
        assert.deepEqual(calls, ['play', 'stop']);
        fs.rmSync(folder, { recursive: true, force: true });
    });
});
