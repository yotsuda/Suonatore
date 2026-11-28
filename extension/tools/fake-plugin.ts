// A plugin's stand-in (docs/DESIGN.md §2): finds the session that has the .lys open, says hello for a
// track, and prints what it is told, one JSON line a message (notes counted, not listed). With --transport
// it also sends a transport now and then, as a playing DAW does.
//
//   node tools/fake-plugin.ts <file.lys> <part> [--score NAME] [--seconds N] [--transport] [--folder DIR]

import * as fs from 'node:fs';
import * as net from 'node:net';
import * as path from 'node:path';
import { pathKey } from '../src/hub.ts';
import { Decoder, PROTOCOL, encode, type Message } from '../src/protocol.ts';
import { sessionsFolder } from '../src/server.ts';

interface SessionFile { protocol: number; port: number; token: string; pid: number; documents: string[] }

/** The sessions on this machine, the one with the file open first. */
export function findSessions(lys: string, folder = sessionsFolder()): SessionFile[] {
    if (!fs.existsSync(folder)) { return []; }
    const all = fs.readdirSync(folder).filter(f => f.endsWith('.json')).flatMap(f => {
        try { return [JSON.parse(fs.readFileSync(path.join(folder, f), 'utf8')) as SessionFile]; } catch { return []; }
    }).filter(s => s.protocol === PROTOCOL);
    const key = pathKey(lys);
    return [...all.filter(s => s.documents.some(d => pathKey(d) === key)), ...all.filter(s => !s.documents.some(d => pathKey(d) === key))];
}

function show(m: Message): string {
    if (m.type === 'part') {
        const notes = m.notes as number[][];
        return JSON.stringify({ ...m, notes: `${notes.length} notes`, first: notes.slice(0, 4) });
    }
    return JSON.stringify(m);
}

async function main(): Promise<void> {
    const args = process.argv.slice(2);
    const opt = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args.splice(i, 2)[1] : undefined; };
    const flag = (name: string) => { const i = args.indexOf(name); if (i >= 0) { args.splice(i, 1); } return i >= 0; };
    const score = opt('--score') ?? null, seconds = Number(opt('--seconds') ?? 0), folder = opt('--folder'), transport = flag('--transport');
    const [lys, part] = args;
    if (!lys || !part) { console.error('usage: node tools/fake-plugin.ts <file.lys> <part> [--score NAME] [--seconds N] [--transport] [--folder DIR]'); process.exit(2); }
    const file = path.resolve(lys);
    for (const s of findSessions(file, folder)) {
        const socket = net.connect(s.port, '127.0.0.1');
        const ok = await new Promise<boolean>(resolve => { socket.once('connect', () => resolve(true)); socket.once('error', () => resolve(false)); });
        if (!ok) { continue; }   // a session whose VS Code is gone
        console.log(JSON.stringify({ connected: s.pid, port: s.port }));
        socket.write(encode({ type: 'hello', protocol: PROTOCOL, token: s.token, plugin: { name: 'fake-plugin', version: '0' }, track: { path: file, score, part } }));
        const decoder = new Decoder();
        socket.on('data', chunk => { for (const m of decoder.push(chunk)) { console.log(show(m)); } });
        socket.on('close', () => process.exit(0));
        let q = 0;
        const timer = transport ? setInterval(() => { q += 0.5; socket.write(encode({ type: 'transport', playing: true, q, bpm: 120, num: 4, den: 4 })); }, 250) : undefined;
        if (seconds > 0) { setTimeout(() => { if (timer) { clearInterval(timer); } socket.end(); }, seconds * 1000); }
        return;
    }
    console.error(`no Suonatore session to reach (${folder ?? sessionsFolder()})`);
    process.exit(1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) { void main(); }
