import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import { Decoder, MAX_FRAME, encode } from '../src/protocol.ts';

describe('frames (docs/DESIGN.md §2.2)', () => {
    it('are a little-endian length and that much UTF-8 JSON', () => {
        const b = encode({ type: 'hello', name: 'ü' });
        assert.equal(b.readUInt32LE(0), b.length - 4);
        assert.deepEqual(JSON.parse(b.subarray(4).toString('utf8')), { type: 'hello', name: 'ü' });
    });

    it('come whole however the bytes are cut, and several at once', () => {
        const bytes = Buffer.concat([encode({ type: 'a', n: 1 }), encode({ type: 'b', s: 'ドレミ' }), encode({ type: 'c' })]);
        for (const size of [1, 3, 7, bytes.length]) {
            const d = new Decoder(), got = [];
            for (let i = 0; i < bytes.length; i += size) { got.push(...d.push(bytes.subarray(i, i + size))); }
            assert.deepEqual(got, [{ type: 'a', n: 1 }, { type: 'b', s: 'ドレミ' }, { type: 'c' }], `cut every ${size} bytes`);
        }
    });

    it('refuse a frame too large, and one that is not an object with a type', () => {
        const head = Buffer.alloc(4); head.writeUInt32LE(MAX_FRAME + 1, 0);
        assert.throws(() => new Decoder().push(head), /a frame of/);
        const body = Buffer.from('[1,2]'), h2 = Buffer.alloc(4); h2.writeUInt32LE(body.length, 0);
        assert.throws(() => new Decoder().push(Buffer.concat([h2, body])), /not a JSON object with a type/);
    });
});
