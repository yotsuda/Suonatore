import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import type { LinkSong } from '../src/lily.ts';
import { Decoder, encode, type Message } from '../src/protocol.ts';
import { Session, sessionsFolder } from '../src/server.ts';
import { findSessions } from '../tools/fake-plugin.ts';

const SONG: LinkSong = {
    Parts: [{ Name: 'lead', Channel: 2, Program: 0, Sung: false, InScore: true, Muted: false, Notes: [{ Q: 0, Len: 0.5, Key: 67, Vel: 80, Ch: 2, Bend: 0, Sung: false, Slot: null }], Pedals: [{ Q: 0, Down: true }], Sound: null, Expression: null, Dynamics: [] }],
    Tempo: [{ Q: 0, Bpm: 100 }], Meters: [{ Q: 0, Num: 3, Den: 4 }], Markers: [], End: 3, TempoKey: 'k', Mix: [], Error: null,
};

/** A client that collects what it is told. */
async function client(port: number) {
    const socket = net.connect(port, '127.0.0.1');
    await new Promise<void>((resolve, reject) => { socket.once('connect', () => resolve()); socket.once('error', reject); });
    const got: Message[] = [];
    const decoder = new Decoder();
    socket.on('data', c => got.push(...decoder.push(c)));
    const until = async (n: number) => { for (let i = 0; i < 200 && got.length < n; i++) { await new Promise(r => setTimeout(r, 10)); } return got; };
    return { socket, got, until };
}

describe('the session (docs/DESIGN.md §2.1)', () => {
    it('listens on 127.0.0.1, writes where it is with its token, and plays a track over TCP', async () => {
        const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'suonatore-'));
        const session = await Session.open({ songs: { song: async () => SONG }, folder });
        try {
            session.setDocuments(['C:\\songs\\book.lys']);
            const file = JSON.parse(fs.readFileSync(session.file, 'utf8'));
            assert.equal(file.port, session.port);
            assert.match(file.token, /^[0-9a-f]{32}$/);
            assert.deepEqual(file.documents, ['C:\\songs\\book.lys']);
            assert.equal(findSessions('c:/songs/book.lys', folder)[0]?.port, session.port);

            const c = await client(session.port);
            // The hello in two pieces, as TCP may cut it.
            const bytes = encode({ type: 'hello', protocol: 1, token: file.token, plugin: { name: 't', version: '1' }, track: { path: 'C:\\songs\\book.lys', score: null, part: 'lead' } });
            c.socket.write(bytes.subarray(0, 5));
            c.socket.write(bytes.subarray(5));
            const got = await c.until(3);
            assert.deepEqual(got.map(m => m.type), ['welcome', 'tempo', 'part']);
            assert.deepEqual(got[2].notes, [[0, 0.5, 67, 80, 2, 0]]);
            assert.deepEqual(got[2].pedals, [[0, true]]);
            assert.equal(session.hub.tracks().length, 1);

            // A wrong token: an error, and the connection ends.
            const bad = await client(session.port);
            bad.socket.write(encode({ type: 'hello', protocol: 1, token: 'nope', track: { path: 'x', score: null, part: 'lead' } }));
            const closed = new Promise(r => bad.socket.once('close', r));
            assert.equal((await bad.until(1))[0].type, 'error');
            await closed;

            c.socket.destroy();
            for (let i = 0; i < 100 && session.hub.tracks().length > 0; i++) { await new Promise(r => setTimeout(r, 10)); }
            assert.equal(session.hub.tracks().length, 0);
        } finally {
            await session.close();
        }
        assert.ok(!fs.existsSync(session.file), 'the file goes with the session');
        fs.rmSync(folder, { recursive: true, force: true });
    });

    it('keeps its files where each system keeps a user\'s state', () => {
        assert.equal(sessionsFolder('win32', { LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local' }, 'C:\\Users\\u'), path.join('C:\\Users\\u\\AppData\\Local', 'Suonatore', 'sessions'));
        assert.equal(sessionsFolder('darwin', {}, '/Users/u'), path.join('/Users/u', 'Library', 'Application Support', 'Suonatore', 'sessions'));
        assert.equal(sessionsFolder('linux', {}, '/home/u'), path.join('/home/u', '.local', 'state', 'suonatore', 'sessions'));
        assert.equal(sessionsFolder('linux', { XDG_STATE_HOME: '/x' }, '/home/u'), path.join('/x', 'suonatore', 'sessions'));
    });
});
