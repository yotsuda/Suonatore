// The session a VS Code window opens for the plugins (docs/DESIGN.md §2.1): a TCP server on 127.0.0.1 at
// a port the system chooses, and the file that says where it is, with the token a plugin must give.

import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { Hub } from './hub.ts';
import type { SongSource } from './lily.ts';
import { Decoder, PROTOCOL, encode } from './protocol.ts';
import { retryHeld } from './retry.ts';

/** The folder of the sessions' files, per user (docs/DESIGN.md §2.1). */
export function sessionsFolder(platform: string = process.platform, env: NodeJS.ProcessEnv = process.env, home: string = os.homedir()): string {
    if (platform === 'win32') { return path.join(env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'Suonatore', 'sessions'); }
    if (platform === 'darwin') { return path.join(home, 'Library', 'Application Support', 'Suonatore', 'sessions'); }
    return path.join(env.XDG_STATE_HOME || path.join(home, '.local', 'state'), 'suonatore', 'sessions');
}

export interface SessionOptions {
    songs: SongSource;
    /** Where the session's file goes (sessionsFolder() unless a test says). */
    folder?: string;
    log?: (s: string) => void;
}

export class Session {
    readonly hub: Hub;
    readonly token = randomBytes(16).toString('hex');
    private readonly server = net.createServer();
    private readonly sockets = new Set<net.Socket>();
    private readonly folder: string;
    private documents: string[] = [];
    port = 0;

    private readonly options: SessionOptions;

    private constructor(options: SessionOptions) {
        this.options = options;
        this.folder = options.folder ?? sessionsFolder();
        this.hub = new Hub(options.songs, this.token, options.log);
    }

    static async open(options: SessionOptions): Promise<Session> {
        const s = new Session(options);
        await s.listen();
        return s;
    }

    get file(): string { return path.join(this.folder, `${process.pid}.json`); }

    /** The .lys files the window has open: a plugin looks for its own among the sessions. */
    setDocuments(documents: string[]): void {
        this.documents = [...documents].sort();
        this.write();
    }

    async close(): Promise<void> {
        try { fs.rmSync(this.file, { force: true }); } catch { /* gone already */ }
        for (const s of this.sockets) { s.destroy(); }
        await new Promise<void>(resolve => this.server.close(() => resolve()));
    }

    private async listen(): Promise<void> {
        this.server.on('connection', socket => this.accept(socket));
        await new Promise<void>((resolve, reject) => {
            this.server.once('error', reject);
            this.server.listen(0, '127.0.0.1', () => resolve());
        });
        this.port = (this.server.address() as net.AddressInfo).port;
        this.write();
    }

    private write(): void {
        if (!this.port) { return; }
        fs.mkdirSync(this.folder, { recursive: true });
        const body = { protocol: PROTOCOL, port: this.port, token: this.token, pid: process.pid, documents: this.documents, updated: new Date().toISOString() };
        // Written whole, then put in place: a plugin never reads half a file.
        const temp = `${this.file}.${randomBytes(4).toString('hex')}.tmp`;
        fs.writeFileSync(temp, JSON.stringify(body, null, 2) + '\n', { mode: 0o600 });
        retryHeld(() => fs.renameSync(temp, this.file));
    }

    private accept(socket: net.Socket): void {
        socket.setNoDelay(true);
        this.sockets.add(socket);
        const conn = {
            send: (m: { type: string }) => { if (!socket.destroyed) { socket.write(encode(m)); } },
            close: () => socket.end(),
        };
        this.hub.attach(conn);
        const decoder = new Decoder();
        // One message after another, in order, each answered before the next is read.
        let queue = Promise.resolve();
        socket.on('data', chunk => {
            let messages;
            try {
                messages = decoder.push(chunk);
            } catch (e) {
                this.options.log?.(`a plugin sent what is not a frame: ${e instanceof Error ? e.message : e}`);
                socket.destroy();
                return;
            }
            for (const m of messages) { queue = queue.then(() => this.hub.receive(conn, m)).catch(e => this.options.log?.(String(e))); }
        });
        const gone = () => { this.sockets.delete(socket); this.hub.detach(conn); };
        socket.on('close', gone);
        socket.on('error', () => socket.destroy());
    }
}
