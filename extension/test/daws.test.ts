import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import * as path from 'node:path';
import { REAPER, dawOfHost, findDaws, inOffer, type Daw } from '../src/daws.ts';

describe('the DAWs (one button for them all)', () => {
    const env = { ProgramFiles: 'C:\\Program Files' };
    const at = (...files: string[]) => (p: string) => files.includes(p);

    it('finds REAPER where it installs itself, or where its setting says', () => {
        const x64 = path.join('C:\\Program Files', 'REAPER (x64)', 'reaper.exe');
        assert.equal(REAPER.find(() => '', at(x64), 'win32', env), x64);
        assert.equal(REAPER.find(() => '', at(), 'win32', env), undefined);
        assert.equal(REAPER.find(k => (k === 'program' ? 'D:\\Apps\\reaper.exe' : ''), at('D:\\Apps\\reaper.exe'), 'win32', env), 'D:\\Apps\\reaper.exe');
        // A setting that names nothing there: not found (not the default place behind it).
        assert.equal(REAPER.find(k => (k === 'program' ? 'D:\\none.exe' : ''), at(x64), 'win32', env), undefined);
        assert.equal(REAPER.find(() => '', at('/Applications/REAPER.app/Contents/MacOS/REAPER'), 'darwin', {}), '/Applications/REAPER.app/Contents/MacOS/REAPER');
    });

    it('knows a DAW by the hello of a plugin inside it, and finds it there afterwards', () => {
        const odd = 'E:\\Music\\REAPER7\\reaper.exe';
        assert.deepEqual(dawOfHost({ name: 'REAPER', program: odd }), { daw: REAPER, program: odd });
        assert.equal(dawOfHost({ name: 'Cubase', program: 'C:\\Program Files\\Steinberg\\Cubase 15\\Cubase15.exe' }), undefined);
        assert.equal(dawOfHost({ name: '', program: '' }), undefined);
        assert.equal(dawOfHost({ name: '', program: 'D:\\x\\reaper.exe' })?.daw, REAPER);
        // Not where REAPER installs itself, but where its plugin said it ran.
        assert.deepEqual(findDaws(() => '', [REAPER], at(odd), { reaper: odd }).map(f => f.program), [odd]);
        assert.deepEqual(findDaws(() => '', [REAPER], at(), { reaper: odd }), []);   // gone since
    });

    it('lists only the installed ones, and offers the one chosen last first', () => {
        const fake = (id: string, program?: string): Daw => ({ id, name: id, find: () => program, setUp: async () => '', recognizes: () => false });
        const daws = [fake('reaper', 'r.exe'), fake('cubase', undefined), fake('other', 'o.exe')];
        const found = findDaws(() => '', daws);
        assert.deepEqual(found.map(f => f.daw.id), ['reaper', 'other']);
        assert.deepEqual(inOffer(found, 'other').map(f => f.daw.id), ['other', 'reaper']);
        assert.deepEqual(inOffer(found, undefined).map(f => f.daw.id), ['reaper', 'other']);
        assert.deepEqual(findDaws(() => '', [fake('cubase')]), []);
    });
});
