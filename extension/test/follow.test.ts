import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { LEADER_SILENT_MS, Leader, TransportLog } from '../src/follow.ts';

describe('the place the preview follows: one track\'s word', () => {
    it('follows the first track to speak, and not the others while it speaks', () => {
        const l = new Leader<string>();
        assert.equal(l.accept('melody', 0), true);
        assert.equal(l.accept('bass', 10), false);
        assert.equal(l.accept('melody', 40), true);
        assert.equal(l.accept('bass', 50), false);
    });

    it('hands over when the leader falls silent, or is gone', () => {
        const l = new Leader<string>();
        l.accept('melody', 0);
        assert.equal(l.accept('bass', LEADER_SILENT_MS - 40), false);
        assert.equal(l.accept('bass', LEADER_SILENT_MS + 1), true);
        assert.equal(l.accept('melody', LEADER_SILENT_MS + 40), false);
        l.forget('bass');
        assert.equal(l.accept('melody', LEADER_SILENT_MS + 80), true);
    });

    it('hands over to a track ahead of where a lagging leader should be (a muted track processed fitfully)', () => {
        const l = new Leader<string>();
        // 120 bpm: 2 quarters a second.
        assert.equal(l.accept('melody', 0, 10, 2), true);
        assert.equal(l.accept('bass', 100, 10.25, 2), false, 'the spread of tracks computed ahead: not a lag');
        assert.equal(l.accept('melody', 200, 10.4, 2), true);
        // melody stands still; bass, at 400 ms, is at 11.1 — melody should be near 10.8.
        assert.equal(l.accept('bass', 400, 11.1, 2), true);
        assert.equal(l.accept('melody', 450, 10.5, 2), false);
    });

    it('takes no stale words: a burst from one track, or a track far ahead (a cycle\'s turn)', () => {
        // (the owner's log: melody1 led at 21.25 just after the cycle turned to 20; the voice joined late and
        // sent 27.63 … 21.29 at once)
        const l = new Leader<string>();
        assert.equal(l.accept('melody1', 0, 21.12, 1.82), true);
        assert.equal(l.accept('melody1', 62, 21.25, 1.82), true);
        assert.equal(l.accept('voice', 65, 27.63, 1.82), false, 'six quarters ahead: a jump, not a lag');
        assert.equal(l.accept('voice', 65, 27.73, 1.82), false, 'queued');
        assert.equal(l.accept('voice', 66, 21.29, 1.82), false, 'queued');
        assert.equal(l.accept('melody1', 124, 21.36, 1.82), true);
        // A burst from the leader itself: its first word stands, the queued ones do not.
        assert.equal(l.accept('melody1', 130, 21.5, 1.82), false);
        assert.equal(l.accept('melody1', 186, 21.48, 1.82), true);
    });

    it('writes what was told, the last ones, when the DAW stops', () => {
        const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'suonatore-log-')), 'logs', 'transport.log');
        const log = new TransportLog(file, 3);
        log.add(1, 'melody', 1.23456, 100, true, true);   // (the first: written at once)
        log.add(2, 'bass', 1.3, 100, true, false);
        log.add(3, 'melody', 1.4, 100, true, true);
        log.add(4, 'melody', 1.5, 100, false, true);
        const rows = fs.readFileSync(file, 'utf8').trim().split('\n').map(r => JSON.parse(r));
        assert.deepEqual(rows, [[2, 'bass', 1.3, 100, true, false], [3, 'melody', 1.4, 100, true, true], [4, 'melody', 1.5, 100, false, true]]);
    });
});
