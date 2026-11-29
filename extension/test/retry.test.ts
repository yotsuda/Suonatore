import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import { retryHeld } from '../src/retry.ts';

describe('a file held a moment by another program', () => {
    it('is tried again while it fails as held, and given up after the tries or at another failure', () => {
        let n = 0;
        const held = () => Object.assign(new Error('held'), { code: 'EPERM' });
        assert.equal(retryHeld(() => { if (++n < 3) { throw held(); } return 'done'; }, 5, 1), 'done');
        assert.equal(n, 3);
        n = 0;
        assert.throws(() => retryHeld(() => { n++; throw held(); }, 4, 1), /held/);
        assert.equal(n, 4);
        n = 0;
        assert.throws(() => retryHeld(() => { n++; throw Object.assign(new Error('gone'), { code: 'ENOENT' }); }, 4, 1), /gone/);
        assert.equal(n, 1);
    });
});
