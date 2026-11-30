import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { bundleHash, installPlugin, vst3Folder } from '../src/plugin.ts';

describe('the plugin the package carries', () => {
    it('goes into the user\'s VST3 folder, once per build', () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'suonatore-plugin-'));
        const carried = path.join(root, 'pkg', 'Suonatore.vst3');
        fs.mkdirSync(path.join(carried, 'Contents', 'x86_64-win'), { recursive: true });
        fs.writeFileSync(path.join(carried, 'Contents', 'x86_64-win', 'Suonatore.vst3'), 'build 1');
        const folder = path.join(root, 'VST3');
        assert.equal(installPlugin(path.join(root, 'none.vst3'), folder).state, 'none');
        assert.equal(installPlugin(carried, folder).state, 'installed');
        assert.equal(bundleHash(path.join(folder, 'Suonatore.vst3')), bundleHash(carried));
        assert.equal(installPlugin(carried, folder).state, 'current');
        // A Suonatore.vst3.new left by an earlier swap that gave up (a DAW held the plugin) is taken away: a DAW loads it as a
        // bundle of its own and plays its old build (owner's report 2026-11-30).
        fs.cpSync(carried, path.join(folder, 'Suonatore.vst3.new'), { recursive: true });
        assert.equal(installPlugin(carried, folder).state, 'current');
        assert.ok(!fs.existsSync(path.join(folder, 'Suonatore.vst3.new')));
        const bin = path.join(carried, 'Contents', 'x86_64-win', 'Suonatore.vst3');
        fs.writeFileSync(bin, 'build 2');
        fs.utimesSync(bin, new Date(Date.now() + 3600e3), new Date(Date.now() + 3600e3));
        assert.equal(installPlugin(carried, folder).state, 'installed');
        assert.equal(fs.readFileSync(path.join(folder, 'Suonatore.vst3', 'Contents', 'x86_64-win', 'Suonatore.vst3'), 'utf8'), 'build 2');
        assert.ok(!fs.existsSync(path.join(folder, 'Suonatore.vst3.new')));
        // A newer build put there by hand stays: the package's older one does not replace it.
        const mine = path.join(folder, 'Suonatore.vst3', 'Contents', 'x86_64-win', 'Suonatore.vst3');
        fs.writeFileSync(mine, 'build 3, by hand');
        fs.utimesSync(mine, new Date(Date.now() + 7200e3), new Date(Date.now() + 7200e3));
        assert.equal(installPlugin(carried, folder).state, 'newer');
        assert.equal(fs.readFileSync(mine, 'utf8'), 'build 3, by hand');
        // …and a package carrying a newer build than that replaces it.
        fs.writeFileSync(bin, 'build 4');
        fs.utimesSync(bin, new Date(Date.now() + 10800e3), new Date(Date.now() + 10800e3));
        assert.equal(installPlugin(carried, folder).state, 'installed');
        assert.equal(fs.readFileSync(mine, 'utf8'), 'build 4');
        fs.rmSync(root, { recursive: true, force: true });
    });

    it('knows where each system keeps a user\'s VST3 plugins', () => {
        assert.equal(vst3Folder('win32', { LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local' }, 'C:\\Users\\u'), path.join('C:\\Users\\u\\AppData\\Local', 'Programs', 'Common', 'VST3'));
        assert.equal(vst3Folder('darwin', {}, '/Users/u'), path.join('/Users/u', 'Library', 'Audio', 'Plug-Ins', 'VST3'));
        assert.equal(vst3Folder('linux', {}, '/home/u'), path.join('/home/u', '.vst3'));
    });
});
