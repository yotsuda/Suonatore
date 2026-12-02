// The host's side in the extension (src/host.ts): the rig's folder, the song as the host takes it, the lines.
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { Lines, RECORDING_TRACK, instrumentsFor, isDrumInstrument, isDrumPart, isOffered, onRecording, recordingTiming, rigFolder, shadowCopy, songMessage } from '../src/host.ts';
import type { LinkSong } from '../src/lily.ts';

test('the rig is <name>.suonatore beside the .lys', () => {
    assert.equal(rigFolder(path.join('C:', 'songs', 'book.lys')), path.join('C:', 'songs', 'book.suonatore'));
});

test('the song as the host takes it: the map, the end, the parts and their mutes', () => {
    const song: LinkSong = {
        Parts: [
            { Name: 'melody', Channel: 0, Program: 0, Sung: false, InScore: true, Muted: false, Notes: [], Pedals: [], Sound: null, Expression: null, Dynamics: [] },
            { Name: 'extra', Channel: 1, Program: 0, Sung: false, InScore: false, Muted: true, Notes: [], Pedals: [], Sound: null, Expression: null, Dynamics: [] },
        ],
        Tempo: [{ Q: 0, Bpm: 120 }, { Q: 8, Bpm: 90 }], Meters: [{ Q: 0, Num: 3, Den: 4 }], Markers: [], End: 16, TempoKey: 'k', Mix: [], Error: null,
    };
    assert.deepEqual(songMessage(song), {
        tempo: [[0, 120], [8, 90]], meters: [[0, 3, 4]], end: 16,
        parts: [{ name: 'melody', muted: false, volume: 0, pan: 0, channel: 0 }, { name: 'extra', muted: true, volume: 0, pan: 0, channel: 1 }],
        master: { volume: 0, pan: 0 },
    });
});

test('the mix goes with the tracks, and a part a voice sings has its voice\'s track (owner\'s request 2026-12-01)', () => {
    const n = (Sung: boolean) => ({ Q: 0, Len: 1, Key: 60, Vel: 90, Ch: 0, Bend: 0, Sung, Slot: null });
    const song: LinkSong = {
        Parts: [
            { Name: 'melody', Channel: 0, Program: 0, Sung: true, InScore: true, Muted: false, Notes: [n(true), n(false)], Pedals: [], Sound: null, Expression: null, Dynamics: [] },
            { Name: 'bass', Channel: 1, Program: 32, Sung: false, InScore: true, Muted: false, Notes: [n(false)], Pedals: [], Sound: null, Expression: null, Dynamics: [] },
            { Name: 'alto', Channel: 2, Program: 0, Sung: true, InScore: true, Muted: false, Notes: [n(true)], Pedals: [], Sound: null, Expression: null, Dynamics: [] },
        ],
        Tempo: [], Meters: [], Markers: [], End: 4, TempoKey: 'k', Error: null,
        Mix: [
            { Kind: 'part', Name: 'bass', Track: 'bass', Volume: -6, Pan: -0.5 },
            { Kind: 'voice', Name: 'melody', Track: 'melody', Volume: 2 },
            { Kind: 'voice', Name: 'alto', Track: 'alto', On: false },
            { Kind: 'score', Name: '', Volume: -3, Pan: 0.25 },
        ],
    };
    assert.deepEqual(songMessage(song).parts, [
        { name: 'melody', muted: false, volume: 0, pan: 0, channel: 0 },
        { name: 'melody (voice)', muted: false, volume: 2, pan: 0, channel: 0 },
        { name: 'bass', muted: false, volume: -6, pan: -0.5, channel: 1 },
        { name: 'alto', muted: false, volume: 0, pan: 0, channel: 2 },
        { name: 'alto (voice)', muted: true, volume: 0, pan: 0, channel: 2 },   // (the mix turns the voice off)
    ]);
    assert.deepEqual(songMessage(song).master, { volume: -3, pan: 0.25 });
});

test('what the preview\'s mixer hears, in place of the score\'s mix (Lily#\'s request 1, 2026-12-02)', () => {
    const n = (Sung: boolean) => ({ Q: 0, Len: 1, Key: 60, Vel: 90, Ch: 0, Bend: 0, Sung, Slot: null });
    const song: LinkSong = {
        Parts: [
            { Name: 'melody', Channel: 0, Program: 0, Sung: true, InScore: true, Muted: true, Notes: [n(true)], Pedals: [], Sound: null, Expression: null, Dynamics: [] },
            { Name: 'bass', Channel: 1, Program: 32, Sung: false, InScore: true, Muted: false, Notes: [n(false)], Pedals: [], Sound: null, Expression: null, Dynamics: [] },
            { Name: 'extra', Channel: 2, Program: 0, Sung: false, InScore: false, Muted: true, Notes: [n(false)], Pedals: [], Sound: null, Expression: null, Dynamics: [] },
        ],
        Tempo: [], Meters: [], Markers: [], End: 4, TempoKey: 'k', Error: null,
        Mix: [{ Kind: 'part', Name: 'bass', Track: 'bass', Volume: -6 }, { Kind: 'score', Name: '', Volume: -3 }],
    };
    const line = (Kind: 'part' | 'voice' | 'score', Name: string | undefined, On: boolean, Volume: number | null, Pan = 0) =>
        ({ Kind, ...(Name !== undefined ? { Name } : {}), On, Gain: Volume === null ? 0 : 10 ** (Volume / 20), Volume, Pan });
    const heard = {
        Lines: [line('part', 'melody', true, 0), line('voice', 'melody', false, 1), line('part', 'bass', true, null), line('part', 'extra', true, -2, 0.5), line('score', undefined, true, -1, -0.25)],
        InstrumentsWithVoices: ['melody'],
    };
    // (the instrument turned on beside its voice, the voice off; a fader down to nothing; a part the score leaves out turned on)
    assert.deepEqual(songMessage(song, heard).parts, [
        { name: 'melody', muted: false, volume: 0, pan: 0, channel: 0 },
        { name: 'melody (voice)', muted: true, volume: 1, pan: 0, channel: 0 },
        { name: 'bass', muted: true, volume: 0, pan: 0, channel: 1 },
        { name: 'extra', muted: false, volume: -2, pan: 0.5, channel: 2 },
    ]);
    assert.deepEqual(songMessage(song, heard).master, { volume: -1, pan: -0.25 });
    // The score's line off: every track silent.
    const off = { ...heard, Lines: heard.Lines.map(l => l.Kind === 'score' ? { ...l, On: false } : l) };
    assert.ok(songMessage(song, off).parts.every(p => p.muted));
    // No preview open: the score's mix, as before.
    assert.deepEqual(songMessage(song, undefined).parts.map(p => p.muted), [true, false, false, true]);
});

test('a score with a recording plays on its bars: a bar\'s tempo its quarters over its seconds (Lily#\'s request 11)', () => {
    // Bars of 4 quarters: 2 s, then 2.5 s, then 2 s again; the first bar line at 1.5 s into the recording, a pickup before it.
    const t = recordingTiming([{ Q: 1, T: 1.5 }, { Q: 5, T: 3.5 }, { Q: 9, T: 6 }, { Q: 13, T: 8 }])!;
    assert.deepEqual(t.tempo, [{ Q: 0, Bpm: 120 }, { Q: 5, Bpm: 96 }, { Q: 9, Bpm: 120 }]);
    // (the map's 0 at the first bar's speed: Q 1 is 0.5 s on it, 1.5 s in the recording)
    assert.equal(t.shift, 1);
    assert.equal(recordingTiming([{ Q: 0, T: 0 }]), undefined);
    assert.equal(recordingTiming([{ Q: 0, T: 1 }, { Q: 4, T: 1 }]), undefined);
    const song: LinkSong = {
        Parts: [{ Name: 'melody', Channel: 0, Program: 0, Sung: false, InScore: true, Muted: false, Notes: [], Pedals: [], Sound: 'HALion Sonic/Piano', Expression: null, Dynamics: [] }],
        Tempo: [{ Q: 0, Bpm: 100 }], Meters: [], Markers: [], End: 16, TempoKey: 'k', Mix: [], Error: null,
    };
    const recording = { File: 'C:/rec.wav', On: true, Gain: 0.5, Volume: -6, Pan: 0.25, Bars: [{ Q: 0, T: 2 }, { Q: 4, T: 4 }] };
    const m = songMessage(song, undefined, recording);
    assert.deepEqual(m.tempo, [[0, 120]]);
    assert.deepEqual(m.parts.at(-1), { name: RECORDING_TRACK, muted: false, volume: -6, pan: 0.25, channel: 0 });
    // Not heard: its track silent, the timing kept.
    const off = songMessage(song, undefined, { ...recording, File: null, On: false });
    assert.deepEqual([off.tempo, off.parts.at(-1)?.muted], [[[0, 120]], true]);
    // None: the score's tempo, no recording track.
    assert.deepEqual(songMessage(song).tempo, [[0, 100]]);
    assert.equal(songMessage(song).parts.length, 1);
    assert.equal(onRecording(song, recording).TempoKey, 'k\nrecording');
});

test('the host runs from a copy: the package\'s file stays free; an older copy goes', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'suonatore-shadow-'));
    const program = path.join(dir, 'suonatore-host.exe');
    fs.writeFileSync(program, 'one');
    const folder = path.join(dir, 'host');
    const first = shadowCopy(program, folder);
    assert.notEqual(first, program);
    assert.equal(fs.readFileSync(first, 'utf8'), 'one');
    assert.equal(shadowCopy(program, folder), first);   // (the same build: the same copy)
    fs.writeFileSync(program, 'two!');
    const second = shadowCopy(program, folder);
    assert.notEqual(second, first);
    assert.deepEqual(fs.readdirSync(folder), [path.basename(second)]);
    assert.equal(shadowCopy(path.join(dir, 'none.exe'), folder), path.join(dir, 'none.exe'));
    fs.rmSync(dir, { recursive: true, force: true });
});

test('a drum instrument is offered a drum part alone, and first', () => {
    const halion = { path: 'h', uid: '1', name: 'HALion Sonic', vendor: 'S', categories: 'Instrument|Synth|Sampler' };
    const ga = { path: 'g', uid: '2', name: 'Groove Agent SE', vendor: 'S', categories: 'Instrument|Drum' };
    const synth = { path: 'p', uid: '3', name: 'Padshop', vendor: 'S', categories: 'Instrument|Synth' };
    assert.equal(isDrumInstrument(ga), true);
    assert.equal(isDrumInstrument(halion), false);
    assert.equal(isDrumInstrument({ ...synth, categories: undefined }), false);
    assert.deepEqual(instrumentsFor([halion, ga, synth], false).map(i => i.name), ['HALion Sonic', 'Padshop']);
    assert.deepEqual(instrumentsFor([halion, ga, synth], true).map(i => i.name), ['Groove Agent SE', 'HALion Sonic', 'Padshop']);
});

test('Omnivocal is not offered: it sings in Cubase alone, and a voice is the singer\'s (owner\'s decision 2026-12-02)', () => {
    const halion = { path: 'h', uid: '1', name: 'HALion Sonic', vendor: 'S', categories: 'Instrument|Synth|Sampler' };
    for (const name of ['Omnivocal', 'Omnivocal Beta']) {
        const omni = { path: 'o', uid: '4', name, vendor: 'Y', categories: 'Instrument|Synth' };
        assert.equal(isOffered(name), false);
        assert.deepEqual(instrumentsFor([halion, omni], false).map(i => i.name), ['HALion Sonic']);
        assert.deepEqual(instrumentsFor([halion, omni], true).map(i => i.name), ['HALion Sonic']);
    }
    assert.equal(isOffered('Omnisphere'), true);
    // A drum part: on the kit's channel, or its notes all a drum's.
    const n = (Ch: number) => ({ Q: 0, Len: 1, Key: 36, Vel: 90, Ch, Bend: 0, Sung: false, Slot: null });
    assert.equal(isDrumPart({ Channel: 9, Notes: [] }), true);
    assert.equal(isDrumPart({ Channel: 2, Notes: [n(9), n(9)] }), true);
    assert.equal(isDrumPart({ Channel: 2, Notes: [n(9), n(2)] }), false);
    assert.equal(isDrumPart({ Channel: 0, Notes: [] }), false);
    assert.equal(isDrumPart(undefined), false);
});

test('lines come whole, however the bytes are cut', () => {
    const l = new Lines();
    assert.deepEqual(l.push('{"a":1}\r\n{"b"'), ['{"a":1}']);
    assert.deepEqual(l.push(':2}\n\n{"c":3}\n'), ['{"b":2}', '{"c":3}']);
    assert.deepEqual(l.push(''), []);
});

// Lily#'s auditions in the part's instrument (Lily#'s owner's decision 2026-12-02): only while the host is up for the .lys and
// the part has the very sound the text writes — the host is never started for an audition, and Lily#'s sound font plays the rest.
test("an audition is the host's only while it is up for the .lys, with the part's sound given", () => {
    const src = fs.readFileSync(path.join(import.meta.dirname, '..', 'src', 'instruments.ts'), 'utf8');
    assert.match(src, /const hostFor = \(lys: vscode\.Uri\) => running\?\.key === pathKey\(lys\.fsPath\) && running\.host\.alive \? running : undefined;/);
    assert.match(src, /if \(!r \|\| r\.applied\.get\(part\) !== sound \|\| notes\.length === 0\) \{ return false; \}/);
    assert.match(src, /r\.host\.send\(\{ cmd: 'audition', part, notes: notes\.map\(n => \[n\.key, n\.atMs, n\.lengthMs\]\), probe: probeVelocity\(drums \? 'drums' : 'single'\) \}\);/);
    assert.doesNotMatch(src.slice(src.indexOf('api.setAuditioner?.({'), src.indexOf("api.setAuditioner?.(undefined)")), /openHost\(/);
});


// Lily#'s owner's request 2026-12-02: the caret on a part's `sound "…"` sounds that sound, in what suits it, while the host
// has it given — loaded already, so at once, and the host never started for it.
test("the caret on a sound hears it in what suits it, only while the host has it given", () => {
    const src = fs.readFileSync(path.join(import.meta.dirname, '..', 'src', 'instruments.ts'), 'utf8');
    const hear = src.slice(src.indexOf('hearSound: (lys, part, sound) => {'), src.indexOf("api.setAuditioner?.(undefined)"));
    assert.match(hear, /if \(!r \|\| r\.applied\.get\(part\) !== sound\) \{ return false; \}/);
    assert.match(hear, /notes: auditionNotes\(kind, auditionKey\(r\.song, part\)\), probe: probeVelocity\(kind\)/);
    assert.doesNotMatch(hear, /openHost\(|AFTER_LOAD_MS/);
});

