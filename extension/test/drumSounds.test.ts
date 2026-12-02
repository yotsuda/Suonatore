// Which saved sounds are drum kits (owner's request 2026-12-02: a drum part's completion offers percussion alone).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { DrumSounds } from '../src/drumSounds.ts';

test('a sound that says nothing of itself: its name — a kit is drums, a pad is not; a file gone is not', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drums-'));
    try {
        const kit = path.join(dir, 'Rock Kit.vstpreset'), pad = path.join(dir, 'Warm Pad.vstpreset');
        fs.writeFileSync(kit, 'not a preset');
        fs.writeFileSync(pad, 'not a preset');
        const d = new DrumSounds(path.join(dir, 'known.json'));
        const files = await d.drumFiles([{ name: 'Rock Kit', file: kit }, { name: 'Warm Pad', file: pad }, { name: 'Gone Kit', file: path.join(dir, 'Gone Kit.vstpreset') }]);
        assert.deepEqual([...files], [kit]);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
