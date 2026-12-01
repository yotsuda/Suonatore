import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { CUBASE, REAPER, cubaseGuide, dawOfHost, findDaws, inOffer, type Daw, reaperLoopScript, reaperPauseScript, reaperPlayScript, reaperScriptName, reaperScriptStale, reaperStopScript } from '../src/daws.ts';

describe('the DAWs (one button for them all)', () => {
    const env = { ProgramFiles: 'C:\\Program Files' };
    const at = (...files: string[]) => async (p: string) => files.includes(p);
    const x64 = path.join('C:\\Program Files', 'REAPER (x64)', 'reaper.exe');

    it('looks for REAPER where it installs itself, or only where its setting says', () => {
        assert.deepEqual(REAPER.candidates(() => '', 'win32', env), [x64, path.join('C:\\Program Files', 'REAPER', 'reaper.exe')]);
        assert.deepEqual(REAPER.candidates(k => (k === 'program' ? 'D:\\Apps\\reaper.exe' : ''), 'win32', env), ['D:\\Apps\\reaper.exe']);
        assert.deepEqual(REAPER.candidates(() => '', 'darwin', {}), ['/Applications/REAPER.app/Contents/MacOS/REAPER']);
    });

    it('finds it where it is, and not behind a setting that names nothing there', async () => {
        assert.deepEqual((await findDaws(() => '', [REAPER], at(x64))).map(f => f.program), process.platform === 'win32' ? [x64] : []);
        assert.deepEqual(await findDaws((_, k) => (k === 'program' ? 'D:\\none.exe' : ''), [REAPER], at(x64)), []);
    });

    it('finds it where Windows says it was installed (a folder of the user\'s choosing)', async () => {
        const mine = 'E:\\Audio\\REAPER (x64)\\reaper.exe';
        const found = await findDaws(() => '', [REAPER], at(mine), {}, { reaper: [mine] });
        assert.deepEqual(found.map(f => f.program), [mine]);
    });

    it('does not wait on one slow place to answer the others', async () => {
        const slow: Daw = { id: 'slow', name: 'slow', candidates: () => ['\\\\gone\\x.exe'], setUp: async () => '', recognizes: () => false };
        const quick: Daw = { id: 'quick', name: 'quick', candidates: () => ['q.exe'], setUp: async () => '', recognizes: () => false };
        const asked: string[] = [];
        const exists = (p: string) => { asked.push(p); return new Promise<boolean>(r => setTimeout(() => r(p === 'q.exe'), p.startsWith('\\\\') ? 50 : 1)); };
        const t0 = Date.now();
        const found = await findDaws(() => '', [slow, quick], exists);
        assert.deepEqual(found.map(f => f.daw.id), ['quick']);
        assert.deepEqual(asked, ['\\\\gone\\x.exe', 'q.exe'], 'both asked at once');
        assert.ok(Date.now() - t0 < 200);
    });

    it('knows a DAW by the hello of a plugin inside it, and finds it there afterwards', async () => {
        const odd = 'E:\\Music\\REAPER7\\reaper.exe';
        assert.deepEqual(dawOfHost({ name: 'REAPER', program: odd }), { daw: REAPER, program: odd });
        assert.equal(dawOfHost({ name: 'Bitwig Studio', program: 'C:\\Program Files\\Bitwig Studio\\Bitwig Studio.exe' }), undefined);
        assert.equal(dawOfHost({ name: '', program: '' }), undefined);
        assert.equal(dawOfHost({ name: '', program: 'D:\\x\\reaper.exe' })?.daw, REAPER);
        // Not where REAPER installs itself, but where its plugin said it ran.
        assert.deepEqual((await findDaws(() => '', [REAPER], at(odd), { reaper: odd })).map(f => f.program), [odd]);
        assert.deepEqual(await findDaws(() => '', [REAPER], at(), { reaper: odd }), []);   // gone since
    });

    it('finds Cubase where Steinberg installs it, the newest first, and knows its plugins\' hello', async () => {
        const list = CUBASE.candidates(() => '', 'win32', env);
        // (the machine's own folder is listed: here the list's shape is what counts)
        assert.ok(list.every(p => /Steinberg\\Cubase \d+[^\\]*\\Cubase \d+[^\\]*\.exe$/.test(p)), list.join('; '));
        assert.deepEqual(CUBASE.candidates(k => (k === 'program' ? 'D:\\Cubase.exe' : ''), 'win32', env), ['D:\\Cubase.exe']);
        assert.equal(dawOfHost({ name: 'Cubase LE', program: 'C:\\Program Files\\Steinberg\\Cubase 16\\Cubase 16.exe' })?.daw, CUBASE);
        assert.equal(dawOfHost({ name: '', program: 'C:\\Program Files\\Steinberg\\Cubase 16\\Cubase 16.exe' })?.daw, CUBASE);
    });

    it('shows the Cubase steps for the score: a track per part, the voices, the mutes, the tempo map', () => {
        const part = (Name: string, Muted = false, Sung = false) => ({ Name, Channel: 0, Program: 0, Sung, InScore: !Muted, Muted, Notes: [], Pedals: [], Sound: null, Expression: null, Dynamics: [] });
        const song = { Parts: [part('melody', false, true), part('bass'), part('extra', true)], Tempo: [], Meters: [], Markers: [], End: 0, TempoKey: '', Mix: [], Error: null };
        const md = cubaseGuide('book', song, 'C:\\x\\book.tempo.mid');
        assert.match(md, /\| melody \| yes \(its voice sings it\) \|\n\| melody \(voice\) \| no \|\n\| bass \| no \|\n\| extra \| yes \(the score does not sound it\) \|/);
        assert.match(md, /Project > Add Track > Instrument/);
        // A part through Cubase's own instrument: the MIDI input, and the monitor (owner's report 2026-11-30: silent without it).
        assert.match(md, /set its \*\*MIDI input\*\* to the part's Suonatore track, \*\*The part\*\*[\s\S]*Turn the new track's \*\*Monitor\*\* on/);
        assert.match(md, /put \*\*Suonatore Capture\*\* \(an Analyzer\) in an insert of \*\*Stereo Out\*\*/);
        assert.match(md, /Install \*\*loopMIDI\*\*, a free virtual MIDI port by Tobias Erichsen: \[tobias-erichsen\.de\/software\/loopmidi\]\(https:\/\/www\.tobias-erichsen\.de\/software\/loopmidi\.html\)/);
        // A part is found by its name exactly (the hub compares it as it is): the steps say so.
        assert.match(md, /capitals and small letters differ \(`Melody` is not `melody`\)/);
        assert.match(md, /`C:\\x\\book\.tempo\.mid`/);
        assert.doesNotMatch(md, /instrument tracks at the most/, 'four tracks: no word of the limit');
        const many = cubaseGuide('big', { ...song, Parts: Array.from({ length: 9 }, (_, i) => part('p' + i)) }, 'x.mid');
        assert.match(many, /Cubase LE makes 8 instrument tracks at the most\*\*, and this score has 9/);
        // The preference that drops an imported file's tempo (the owner found it, Cubase LE 16), named in English alone.
        assert.match(md, /Edit > Preferences > MIDI > Import and Export\*\*, under the MIDI file import options, turn \*\*Ignore Tempo Track Events\*\* off — /);
        assert.doesNotMatch(md, /[ぁ-んァ-ヶ一-龠]/, 'English alone, for now');
    });

    it('asks only for the tempo map again when the score\'s tracks already play in Cubase', async () => {
        const part = (Name: string, Muted = false) => ({ Name, Channel: 0, Program: 0, Sung: false, InScore: !Muted, Muted, Notes: [], Pedals: [], Sound: null, Expression: null, Dynamics: [] });
        const song = { Parts: [part('melody'), part('bass'), part('extra', true)], Tempo: [{ Q: 0, Bpm: 90 }], Meters: [], Markers: [], End: 4, TempoKey: '', Mix: [], Error: null };
        const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'suonatore-cubase-'));
        const shown: string[] = [];
        const request = (connected: string[], tempoAgain = true) => ({ tempoAgain, lys: 'x.lys', score: null, song, title: 'book', setting: () => '', storage, guide: async (md: string) => { shown.push(md); }, connected });
        await CUBASE.setUp('Cubase.exe', request(['melody']));
        await CUBASE.setUp('Cubase.exe', request(['melody', 'bass']));   // (the muted extra need not be made)
        assert.match(shown[0], /^# Cubase for book/);
        assert.match(shown[1], /^# Cubase: the tempo map of book, again/);
        assert.ok(fs.existsSync(path.join(storage, 'cubase', 'book.tempo.mid')));
        assert.ok(fs.existsSync(path.join(storage, 'cubase', 'book.dawproject')));
        assert.ok(fs.existsSync(path.join(storage, 'cubase', 'book.tempo.smt')));
        // Nothing put on the clipboard by itself: each path has a Copy button in the steps' panel (owner 2026-11-29).
        assert.doesNotMatch(shown.join('\n'), /clipboard/);
        assert.match(shown[1], /## Cubase Pro[\s\S]*File > Import > Tempo Track[\s\S]*book\.tempo\.smt[\s\S]*## Cubase LE, Elements, Artist[\s\S]*book\.tempo\.mid/);
        // The plug button (no tempoAgain): the first steps, whatever is connected.
        await CUBASE.setUp('Cubase.exe', request(['melody', 'bass'], false));
        assert.match(shown[2], /^# Cubase for book/);
        assert.match(shown[0], /## Cubase Pro or Artist \(14\.0\.20 and later\): one import[\s\S]*book\.dawproject[\s\S]*## Cubase LE or Elements: by hand/);
        // (into a new, empty project: into one with the tracks, every track came twice — owner's report 2026-11-29)
        assert.match(shown[0], /In a new, empty project \(\*\*File > New Project\*\*/);
        fs.rmSync(storage, { recursive: true, force: true });
    });

    it('lists only the installed ones, and offers the one chosen last first', async () => {
        const fake = (id: string, program?: string): Daw => ({ id, name: id, candidates: () => (program ? [program] : []), setUp: async () => '', recognizes: () => false });
        const daws = [fake('reaper', 'r.exe'), fake('cubase', undefined), fake('other', 'o.exe')];
        const found = await findDaws(() => '', daws, at('r.exe', 'o.exe'));
        assert.deepEqual(found.map(f => f.daw.id), ['reaper', 'other']);
        assert.deepEqual(inOffer(found, 'other').map(f => f.daw.id), ['other', 'reaper']);
        assert.deepEqual(inOffer(found, undefined).map(f => f.daw.id), ['reaper', 'other']);
        assert.deepEqual(await findDaws(() => '', [fake('cubase')], at()), []);
    });
    it('plays REAPER for the preview\'s Play from the quarter — moved there while it plays — and stops it', () => {
        // (owner's requests 2026-11-29: the preview's Play plays the DAW; pressed while it plays, moved, not stopped and played)
        const plain = reaperPlayScript(16.0000004);
        assert.match(plain, /^-- Suonatore: the Lily# preview's Play, from its A flag's bar\nlocal id = tostring\(reaper\.time_precise\(\)\)\nreaper\.SetExtState\("Suonatore", "play", id, false\)\nlocal at = reaper\.TimeMap2_QNToTime\(0, 16\)\nreaper\.GetSetRepeat\(0\)\nif reaper\.GetPlayState\(\) & 1 == 1 then\n  reaper\.SetEditCurPos\(at, true, true\)\nelse\n  reaper\.SetEditCurPos\(at, true, false\)\n  reaper\.OnPlayButton\(\)\nend\n$/);
        assert.match(reaperPlayScript(-1), /TimeMap2_QNToTime\(0, 0\)/);
        // A-B with the loop button in: REAPER loops A to B, the repeat on.
        const round = reaperPlayScript(8, 16, true);
        assert.match(round, /reaper\.GetSet_LoopTimeRange\(true, true, at, reaper\.TimeMap2_QNToTime\(0, 16\), false\)\nreaper\.GetSetRepeat\(1\)\n/);
        assert.doesNotMatch(round, /watch/);
        // A-B alone: once, the repeat off, a watcher stopping REAPER at B — letting go when another Play or Stop marks REAPER.
        const once = reaperPlayScript(8, 16, false);
        assert.match(once, /reaper\.GetSetRepeat\(0\)/);
        assert.match(once, /local stopAt = reaper\.TimeMap2_QNToTime\(0, 16\)[\s\S]*if reaper\.GetExtState\("Suonatore", "play"\) ~= id then return end[\s\S]*if pos >= stopAt - 0\.05 and pos < stopAt \+ 0\.5 then reaper\.OnStopButton\(\) return end[\s\S]*reaper\.defer\(watch\)\n$/);
        // The loop button turned while it plays: no seek, no play — the repeat off and a watcher, or the loop on.
        const off = reaperLoopScript(8, 16, false);
        assert.doesNotMatch(off, /SetEditCurPos|OnPlayButton/);
        assert.match(off, /reaper\.SetExtState\("Suonatore", "play", id, false\)[\s\S]*reaper\.GetSetRepeat\(0\)[\s\S]*local stopAt = reaper\.TimeMap2_QNToTime\(0, 16\)/);
        assert.match(reaperLoopScript(8, 16, true), /reaper\.GetSet_LoopTimeRange\(true, true, at, reaper\.TimeMap2_QNToTime\(0, 16\), false\)\nreaper\.GetSetRepeat\(1\)\n\n?$/);
        assert.match(reaperLoopScript(8, null, false), /reaper\.GetSetRepeat\(0\)\n$/);
        // Pause: paused, or on again; the watcher waits through it (it lets go only when REAPER stops).
        assert.equal(reaperPauseScript(), "-- Suonatore: the Lily# preview's Pause\nreaper.OnPauseButton()\n");
        assert.match(once, /local state = reaper\.GetPlayState\(\)\n  if waits > 6 and state == 0 then return end\n  if waits > 6 and state & 1 == 1 then/);
        // A script that goes on running is written under a name of its own each time: REAPER, told to run a script still
        // running, ended it (owner's report 2026-11-29: Play pressed while A-B played went neither to A nor stopped at B).
        assert.equal(reaperScriptName('play.lua', once, 1795960000000), 'play-1795960000000.lua');
        assert.equal(reaperScriptName('play.lua', plain, 1795960000000), 'play.lua');
        assert.equal(reaperScriptName('stop.lua', reaperStopScript(), 1), 'stop.lua');
        assert.ok(reaperScriptStale('play.lua', 'play-1795959000000.lua', 1795960000000));
        assert.ok(!reaperScriptStale('play.lua', 'play-1795959990000.lua', 1795960000000));
        assert.ok(!reaperScriptStale('play.lua', 'loop-1795959000000.lua', 1795960000000));
        assert.ok(!reaperScriptStale('play.lua', 'play.lua', 1795960000000));
        assert.match(reaperStopScript(), /^-- Suonatore[^\n]*\nreaper\.SetExtState\("Suonatore", "play", tostring\(reaper\.time_precise\(\)\), false\)\nreaper\.OnStopButton\(\)\n$/);
    });
});
