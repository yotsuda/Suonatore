import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import { Hub, pathKey, type Connection } from '../src/hub.ts';
import type { LinkSong } from '../src/lily.ts';
import type { Message } from '../src/protocol.ts';

const TOKEN = '0123456789abcdef0123456789abcdef';

function song(lead: number[], bpm = 120, extra: Partial<LinkSong> = {}): LinkSong {
    const part = (Name: string, keys: number[], Muted = false) => ({
        Name, Channel: 0, Program: 73, Sung: false, InScore: !Muted, Muted,
        Notes: keys.map((Key, i) => ({ Q: i, Len: 1, Key, Vel: 90, Ch: 0, Bend: 0, Sung: false, Slot: null })), Pedals: [], Sound: null, Expression: null, Dynamics: [],
    });
    return {
        Parts: [part('lead', lead), part('spare', [60], true)],
        Tempo: [{ Q: 0, Bpm: bpm }], Meters: [{ Q: 0, Num: 4, Den: 4 }], Markers: [{ Q: 0, Name: 'A' }, { Q: 8, Name: 'End' }],
        End: 8, TempoKey: `key${bpm}`, Mix: [], Error: null, ...extra,
    };
}

class Conn implements Connection {
    sent: Message[] = [];
    closed = false;
    send(m: Message) { this.sent.push(m); }
    close() { this.closed = true; }
    take() { const s = this.sent; this.sent = []; return s; }
}

function setup(current: { song: LinkSong | Error }, calls: string[] = []) {
    const hub = new Hub({
        song: async (path, score) => {
            calls.push(`${path}|${score}`);
            await new Promise(r => setTimeout(r, 5));
            if (current.song instanceof Error) { throw current.song; }
            return current.song;
        },
    }, TOKEN);
    return hub;
}

const hello = (part = 'lead', extra: object = {}) => ({ type: 'hello', protocol: 1, token: TOKEN, plugin: { name: 'test', version: '1' }, track: { path: 'C:\\songs\\book.lys', score: null, part }, ...extra });

describe('the hub (docs/DESIGN.md §2.3–2.4)', () => {
    it('answers a hello with welcome, the tempo map and the part', async () => {
        const hub = setup({ song: song([60, 62]) }), c = new Conn();
        hub.attach(c);
        await hub.receive(c, hello());
        const [welcome, tempo, part, ...rest] = c.take();
        assert.equal(welcome.type, 'welcome');
        assert.deepEqual(tempo, { type: 'tempo', key: 'key120', tempo: [[0, 120]], meters: [[0, 4, 4]], markers: [[0, 'A'], [8, 'End']], end: 8 });
        assert.deepEqual(part, { type: 'part', version: 1, name: 'lead', channel: 0, program: 73, muted: false, inScore: true, notes: [[0, 1, 60, 90, 0, 0], [1, 1, 62, 90, 0, 0]], pedals: [] });
        assert.deepEqual(rest, []);
        assert.equal(hub.tracks().length, 1);
    });

    it('refuses a wrong token, another protocol, or a hello without its track — and closes', async () => {
        for (const bad of [hello('lead', { token: 'f'.repeat(32) }), hello('lead', { protocol: 2 }), { ...hello(), track: { path: 'x.lys' } }]) {
            const hub = setup({ song: song([60]) }), c = new Conn();
            hub.attach(c);
            await hub.receive(c, bad);
            assert.equal(c.sent.length, 1);
            assert.equal(c.sent[0].type, 'error');
            assert.ok(c.closed);
            assert.equal(hub.tracks().length, 0);
        }
        const hub = setup({ song: song([60]) }), c = new Conn();
        hub.attach(c);
        await hub.receive(c, { type: 'transport', playing: true, q: 0, bpm: 120, num: 4, den: 4 });
        assert.equal(c.sent[0].type, 'error');
    });

    it('tells a part again only when its notes changed, the map only when it did', async () => {
        const current = { song: song([60, 62]) };
        const hub = setup(current), c = new Conn();
        hub.attach(c);
        await hub.receive(c, hello());
        c.take();
        await hub.songChanged('c:/songs/BOOK.lys');           // the same file, spelt otherwise (Windows)
        assert.deepEqual(c.take(), [], 'nothing changed');
        current.song = song([60, 64]);
        await hub.songChanged('C:\\songs\\book.lys');
        const sent = c.take();
        assert.deepEqual(sent.map(m => m.type), ['part']);
        assert.equal(sent[0].version, 2);
        current.song = song([60, 64], 90);
        await hub.songChanged('C:\\songs\\book.lys');
        assert.deepEqual(c.take().map(m => m.type), ['tempo']);
        await hub.songChanged('C:\\songs\\other.lys');
        assert.deepEqual(c.take(), []);
    });

    it('says when the part is gone or the score has errors, keeps quiet then, and says ok when it is back', async () => {
        const current: { song: LinkSong | Error } = { song: song([60]) };
        const hub = setup(current), c = new Conn();
        hub.attach(c);
        await hub.receive(c, hello());
        c.take();
        current.song = { ...song([60]), Error: 'Line 3, Col 1: unexpected }' };
        await hub.songChanged('C:\\songs\\book.lys');
        assert.deepEqual(c.take(), [{ type: 'status', state: 'error', message: 'Line 3, Col 1: unexpected }' }]);
        await hub.songChanged('C:\\songs\\book.lys');
        assert.deepEqual(c.take(), [], 'said once');
        current.song = new Error('the language server is not running');
        await hub.songChanged('C:\\songs\\book.lys');
        assert.deepEqual(c.take(), [{ type: 'status', state: 'error', message: 'the language server is not running' }]);
        current.song = { ...song([60]), Parts: song([60]).Parts.filter(p => p.Name !== 'lead') };
        await hub.songChanged('C:\\songs\\book.lys');
        const gone = c.take();
        assert.equal(gone.length, 1);
        assert.equal(gone[0].state, 'noPart');
        current.song = song([60]);
        await hub.songChanged('C:\\songs\\book.lys');
        assert.deepEqual(c.take(), [{ type: 'status', state: 'ok', message: '' }], 'the same notes as before: no part, only ok');
    });

    it('gives each track its own part and default mute; one song fetched for them all', async () => {
        const calls: string[] = [];
        const hub = setup({ song: song([60]) }, calls), a = new Conn(), b = new Conn();
        hub.attach(a); hub.attach(b);
        await Promise.all([hub.receive(a, hello('lead')), hub.receive(b, hello('spare'))]);
        assert.equal(a.sent.find(m => m.type === 'part')!.muted, false);
        assert.equal(b.sent.find(m => m.type === 'part')!.muted, true);
        calls.length = 0;
        await hub.songChanged('C:\\songs\\book.lys');
        assert.deepEqual(calls, ['C:\\songs\\book.lys|null']);
    });

    it('fetches once more when the song changes while it is being fetched, and tells the latest', async () => {
        const current = { song: song([60]) }, calls: string[] = [];
        const hub = setup(current, calls), c = new Conn();
        hub.attach(c);
        await hub.receive(c, hello());
        c.take(); calls.length = 0;
        current.song = song([61]);
        const first = hub.songChanged('C:\\songs\\book.lys');
        current.song = song([62]);
        const second = hub.songChanged('C:\\songs\\book.lys');
        const third = hub.songChanged('C:\\songs\\book.lys');
        await Promise.all([first, second, third]);
        assert.ok(calls.length <= 2, `${calls.length} fetches`);
        const parts = c.take().filter(m => m.type === 'part');
        assert.deepEqual((parts.at(-1)!.notes as number[][])[0][2], 62);
    });

    it('keeps a transport, and a track gone is gone', async () => {
        const hub = setup({ song: song([60]) }), c = new Conn();
        const heard: number[] = [];
        hub.onTransport = (_t, t) => heard.push(t.q);
        hub.attach(c);
        await hub.receive(c, hello());
        // The place, when the DAW was there (the preview places the place then) and how far ahead of what is heard it computes.
        await hub.receive(c, { type: 'transport', playing: true, q: 4.5, bpm: 120, num: 4, den: 4, at: 1795941994513.5, lead: 195.5 });
        await hub.receive(c, { type: 'transport', playing: 'yes', q: 5 });
        // (one without its time or its lead is no transport)
        await hub.receive(c, { type: 'transport', playing: true, q: 5, bpm: 120, num: 4, den: 4 });
        assert.deepEqual(heard, [4.5]);
        assert.deepEqual([hub.tracks()[0].transport?.q, hub.tracks()[0].transport?.at, hub.tracks()[0].transport?.lead], [4.5, 1795941994513.5, 195.5]);
        // When it was told: a track the DAW stops processing (muted) tells no stop, and its "playing" goes stale.
        assert.ok(Math.abs(Date.now() - (hub.tracks()[0].transportAt ?? 0)) < 1000);
        // …and the stretch the DAW loops, when it loops.
        await hub.receive(c, { type: 'transport', playing: true, q: 9, bpm: 120, num: 4, den: 4, at: 1, lead: 0, cycleStart: 8, cycleEnd: 16 });
        assert.deepEqual([hub.tracks()[0].transport?.cycleStart, hub.tracks()[0].transport?.cycleEnd], [8, 16]);
        await hub.receive(c, { type: 'transport', playing: true, q: 9, bpm: 120, num: 4, den: 4, at: 1, lead: 0, cycleStart: 8, cycleEnd: 8 });
        assert.equal(hub.tracks()[0].transport?.cycleEnd, undefined);
        hub.detach(c);
        assert.equal(hub.tracks().length, 0);
    });

    it('tells the sound font after the welcome, and again when it changes', async () => {
        const hub = setup({ song: song([60]) }), c = new Conn();
        let font = 'C:\\fonts\\a.sf3';
        hub.soundFont = () => font;
        hub.attach(c);
        await hub.receive(c, hello());
        assert.deepEqual(c.take().slice(0, 2), [{ type: 'welcome', protocol: 1, server: { name: 'Suonatore', version: '0.0.1' } }, { type: 'sound', soundFont: 'C:\\fonts\\a.sf3' }]);
        font = 'C:\\fonts\\b.sf2';
        hub.soundFontChanged();
        assert.deepEqual(c.take(), [{ type: 'sound', soundFont: 'C:\\fonts\\b.sf2' }]);
    });

    it('gives a voice\'s track the tempo map and its voice as audio, again when it is sung anew', async () => {
        const hub = setup({ song: song([60]) }), c = new Conn();
        let voices = [{ name: 'lead', file: 'C:\\stems\\lead-1.wav', at: -0.3 }];
        let asked = 0;
        hub.voices = async () => { asked++; return voices; };
        hub.attach(c);
        await hub.receive(c, hello('lead (voice)'));
        const sent = c.take();
        assert.deepEqual(sent.map(m => m.type), ['welcome', 'tempo', 'audio']);   // no part, no noPart
        assert.deepEqual(sent[2], { type: 'audio', version: 1, file: 'C:\\stems\\lead-1.wav', at: -0.3 });
        await hub.voicesChanged('C:\\songs\\book.lys');
        assert.deepEqual(c.take(), [], 'the same voice: nothing');
        voices = [{ name: 'lead', file: 'C:\\stems\\lead-2.wav', at: -0.3 }];
        await hub.voicesChanged('c:/songs/BOOK.lys');
        assert.deepEqual(c.take(), [{ type: 'audio', version: 2, file: 'C:\\stems\\lead-2.wav', at: -0.3 }]);
        voices = [];
        await hub.voicesChanged('C:\\songs\\book.lys');
        const none = c.take();
        assert.equal(none[0].state, 'noVoice');
        // A part's track is not asked for voices.
        const p = new Conn();
        hub.attach(p);
        asked = 0;
        await hub.receive(p, hello('lead'));
        assert.equal(asked, 0);
        assert.ok(p.take().some(m => m.type === 'part'));
    });

    it('tells Suonatore\'s own player a sung part without the notes its voice sings, once the voice is there (a DAW, whole)', async () => {
        // Owner's request 2026-12-01: a part a singer sings sounds its voice; the instrument stands in until the voice comes.
        const sung = song([60, 62], 120);
        sung.Parts[0].Notes[0].Sung = true;
        const hub = setup({ song: sung });
        let voices: { name: string; file: string; at: number }[] = [];
        hub.voices = async () => voices;
        const own = { plugin: { name: 'Suonatore', version: '1', host: { name: 'Suonatore Host', program: 'C:\\x\\suonatore-host.exe' } } };
        const inst = new Conn(), voice = new Conn(), daw = new Conn();
        for (const c of [inst, voice, daw]) { hub.attach(c); }
        await hub.receive(inst, hello('lead', own));
        await hub.receive(daw, hello('lead', { plugin: { name: 'Suonatore', version: '1', host: { name: 'REAPER', program: 'reaper.exe' } } }));
        const keys = (c: Conn) => c.take().filter(m => m.type === 'part').map(m => (m.notes as number[][]).map(n => n[2]));
        assert.deepEqual(keys(inst), [[60, 62]], 'no voice yet: the instrument stands in, whole');
        await hub.receive(voice, hello('lead (voice)', own));   // (no voice sings yet)
        assert.deepEqual(keys(inst), []);
        voices = [{ name: 'lead', file: 'C:\\stems\\lead.wav', at: 0 }];
        await hub.voicesChanged('C:\\songs\\book.lys');
        assert.deepEqual(keys(inst), [[62]], 'the voice there: the note it sings left to it');
        assert.deepEqual(keys(daw), [[60, 62]], 'a DAW\'s track: the part whole');
        voices = [];
        await hub.voicesChanged('C:\\songs\\book.lys');
        assert.deepEqual(keys(inst), [[60, 62]], 'the voice gone: the instrument whole again');
    });

    it('tells Suonatore\'s own player the sung notes too where the preview\'s mixer turned the instrument on beside the voice', async () => {
        // Lily#'s request 1, 2026-12-02: the preview's mixer heard; a DAW's mixer is the DAW's.
        const sung = song([60, 62], 120);
        sung.Parts[0].Notes[0].Sung = true;
        const hub = setup({ song: sung });
        hub.voices = async () => [{ name: 'lead', file: 'C:\\stems\\lead.wav', at: 0 }];
        let withVoices: string[] = [];
        let asked = 0;
        hub.heard = async () => { asked++; return { Lines: [], InstrumentsWithVoices: withVoices }; };
        const own = { plugin: { name: 'Suonatore', version: '1', host: { name: 'Suonatore Host', program: 'C:\\x\\suonatore-host.exe' } } };
        const inst = new Conn(), voice = new Conn(), daw = new Conn();
        for (const c of [inst, voice, daw]) { hub.attach(c); }
        await hub.receive(daw, hello('lead', { plugin: { name: 'Suonatore', version: '1', host: { name: 'REAPER', program: 'reaper.exe' } } }));
        assert.equal(asked, 0, 'a DAW alone: the preview\'s mixer not asked');
        await hub.receive(inst, hello('lead', own));
        await hub.receive(voice, hello('lead (voice)', own));
        const keys = (c: Conn) => c.take().filter(m => m.type === 'part').map(m => (m.notes as number[][]).map(n => n[2]));
        assert.deepEqual(keys(inst).at(-1), [62]);
        withVoices = ['lead'];
        await hub.heardChanged('C:\\songs\\book.lys');
        assert.deepEqual(keys(inst), [[60, 62]], 'the instrument on beside the voice: both');
        withVoices = [];
        await hub.heardChanged('C:\\songs\\book.lys');
        assert.deepEqual(keys(inst), [[62]]);
        assert.deepEqual(keys(daw).at(-1) ?? [60, 62], [60, 62], 'a DAW\'s track: the part whole');
    });

    it('puts Suonatore\'s own player on a recording\'s bars: its map, the recording\'s track, the voices on its seconds', async () => {
        // Lily#'s request 11, 2026-12-03; a DAW plays the score's tempo.
        const sung = song([60, 62], 100);
        sung.Parts[0].Notes[0].Sung = true;
        const hub = setup({ song: sung });
        const asked: boolean[] = [];
        hub.voices = async (_p, _s, onRec) => { asked.push(onRec); return [{ name: 'lead', file: onRec ? 'C:\\stems\\rec.wav' : 'C:\\stems\\score.wav', at: onRec ? 3 : 0 }]; };
        // (bars of 2 s from 1.5 s into the recording: 120 bpm, the map's 0 at the recording's 1.5 s)
        let recording: { File: string | null; On: boolean; Gain: number; Volume: number | null; Pan: number; Bars: { Q: number; T: number }[] } | undefined =
            { File: 'C:\\rec\\take.wav', On: true, Gain: 1, Volume: 0, Pan: 0, Bars: [{ Q: 0, T: 1.5 }, { Q: 4, T: 3.5 }] };
        hub.recording = async () => recording;
        const own = { plugin: { name: 'Suonatore', version: '1', host: { name: 'Suonatore Host', program: 'C:\\x\\suonatore-host.exe' } } };
        const inst = new Conn(), voice = new Conn(), rec = new Conn(), daw = new Conn();
        for (const c of [inst, voice, rec, daw]) { hub.attach(c); }
        await hub.receive(daw, hello('lead', { plugin: { name: 'Suonatore', version: '1', host: { name: 'REAPER', program: 'reaper.exe' } } }));
        await hub.receive(inst, hello('lead', own));
        await hub.receive(voice, hello('lead (voice)', own));
        await hub.receive(rec, hello('(recording)', own));
        await new Promise(r => setTimeout(r, 30));
        const tempo = (c: Conn) => c.sent.filter(m => m.type === 'tempo').at(-1)?.tempo;
        assert.deepEqual(tempo(inst), [[0, 120]]);
        assert.deepEqual(tempo(rec), [[0, 120]]);
        assert.deepEqual(tempo(daw), [[0, 100]], 'a DAW: the score\'s tempo');
        const audio = (c: Conn) => c.sent.filter(m => m.type === 'audio').at(-1);
        assert.deepEqual([audio(rec)?.file, audio(rec)?.at], ['C:\\rec\\take.wav', -1.5]);
        assert.deepEqual([audio(voice)?.file, audio(voice)?.at], ['C:\\stems\\rec.wav', 1.5], 'the voice on the recording\'s seconds, placed on the map');
        assert.ok(rec.sent.every(m => m.type !== 'part' && !(m.type === 'status' && m.state !== 'ok')), 'the recording\'s track is no part');
        // The recording gone (Timing: Score): the score's tempo again, the voices on its seconds.
        recording = undefined;
        await hub.heardChanged('C:\\songs\\book.lys');
        await new Promise(r => setTimeout(r, 30));
        assert.deepEqual(tempo(inst), [[0, 100]]);
        assert.deepEqual([audio(voice)?.file, audio(voice)?.at], ['C:\\stems\\score.wav', 0]);
        assert.ok(asked.includes(true) && asked.includes(false));
    });

    it('reads a path the same whatever its spelling', () => {
        assert.equal(pathKey('C:\\Songs\\Book.lys', 'win32'), pathKey('c:/songs/book.lys', 'win32'));
        assert.notEqual(pathKey('/songs/Book.lys', 'linux'), pathKey('/songs/book.lys', 'linux'));
    });
});
