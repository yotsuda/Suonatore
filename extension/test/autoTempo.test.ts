import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import { AutoTempo } from '../src/autoTempo.ts';

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

function setup(reaper: string | null = 'reaper.exe') {
    const writes: string[] = [];
    const state = { playing: false, reaper: reaper ?? undefined };
    const auto = new AutoTempo<{ key: string }>({
        restMs: 30, retryMs: 20, keyOf: s => s.key,
        reaperFor: () => state.reaper, playing: () => state.playing,
        write: async (_p, s, program) => { writes.push(`${s.key}@${program}`); },
    });
    return { auto, writes, state };
}

describe('the tempo map written into REAPER by itself (owner 2026-11-29)', () => {
    it('writes a new map once it has rested, and not the first one seen', async () => {
        const { auto, writes } = setup();
        auto.seen('a.lys', { key: 'k100' });
        await sleep(60);
        assert.deepEqual(writes, [], 'the first song is what the set-up wrote');
        auto.seen('a.lys', { key: 'k1' });          // `tempo 4 = 1` on its way…
        await sleep(10);
        auto.seen('a.lys', { key: 'k120' });        // …to 120
        await sleep(60);
        assert.deepEqual(writes, ['k120@reaper.exe'], 'only the rested one');
        auto.seen('a.lys', { key: 'k120' });
        await sleep(60);
        assert.deepEqual(writes, ['k120@reaper.exe'], 'the same map: nothing');
        auto.dispose();
    });

    it('waits for the DAW to stop', async () => {
        const { auto, writes, state } = setup();
        auto.seen('a.lys', { key: 'k100' });
        state.playing = true;
        auto.seen('a.lys', { key: 'k120' });
        await sleep(90);
        assert.deepEqual(writes, []);
        state.playing = false;
        await sleep(50);
        assert.deepEqual(writes, ['k120@reaper.exe']);
        auto.dispose();
    });

    it('writes nothing where no REAPER plays the file, and nothing after a set-up wrote the map', async () => {
        const none = setup(null);
        none.auto.seen('a.lys', { key: 'k100' });
        none.auto.seen('a.lys', { key: 'k120' });
        await sleep(60);
        assert.deepEqual(none.writes, []);
        const { auto, writes } = setup();
        auto.seen('a.lys', { key: 'k100' });
        auto.seen('a.lys', { key: 'k120' });
        auto.written('a.lys', { key: 'k120' });     // the button, meanwhile
        await sleep(60);
        assert.deepEqual(writes, []);
        auto.dispose(); none.auto.dispose();
    });
});
