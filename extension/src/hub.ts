// The tracks of the DAW and what each is told (docs/DESIGN.md §2.3–2.4): a plugin says hello with the
// session's token and its track (a .lys, a score, a part); the hub answers with the tempo map and the part,
// and again whenever the song changes — a part only when its notes did, the map only when it did.
// No sockets and no VS Code here: a connection is what can send and close.

import { timingSafeEqual } from 'node:crypto';
import type { LinkHeard, LinkPart, LinkRecording, LinkSong, SongSource } from './lily.ts';
import { expressionOf } from './expression.ts';
import { onRecording, RECORDING_TRACK, recordingTiming } from './host.ts';
import { PROTOCOL, type Message } from './protocol.ts';

export const SERVER = { name: 'Suonatore', version: '0.0.1' };

export interface Connection {
    send(message: Message): void;
    close(): void;
}

export interface Track { path: string; score: string | null; part: string }
/** The plugin as it says hello: its name and version, and the DAW it is in (its name and program). */
export interface Plugin { name: string; version: string; host: { name: string; program: string } }
/** at: when q held, the system clock's ms since 1970. lead: how far ahead of what is heard the DAW computes, ms.
 *  cycleStart/cycleEnd: the stretch the DAW loops, when it loops. */
export interface Transport { playing: boolean; q: number; bpm: number; num: number; den: number; at: number; lead: number; cycleStart?: number; cycleEnd?: number }

interface Peer {
    conn: Connection;
    track?: Track;
    plugin?: Plugin;
    version: number;
    lastPart?: string;
    lastTempo?: string;
    lastStatus?: string;
    lastAudio?: string;
    transport?: Transport;
    /** When the transport was last told (ms): a track the DAW stops processing (muted) tells no stop. */
    transportAt?: number;
}

/** The same file whatever the spelling: separators, and on Windows and macOS the case. */
export function pathKey(path: string, platform: string = process.platform): string {
    const p = path.replace(/\\/g, '/').replace(/\/+$/, '');
    return platform === 'win32' || platform === 'darwin' ? p.toLowerCase() : p;
}

/** A voice of the song, as Lily#'s stems give it: its name (the part it sings, `melody#2` for a second), its WAV, and where it starts in the score's seconds. */
export interface Voice { name: string; file: string; at: number }
/** A voice's track is named after the part it sings and ` (voice)` (as Lily# names a chord track `NAME (chords)`). */
export const VOICE_SUFFIX = ' (voice)';
export const isVoice = (t: Track) => t.part.endsWith(VOICE_SUFFIX);
export const voiceOf = (t: Track) => t.part.slice(0, -VOICE_SUFFIX.length);

const songKey = (t: Track) => `${pathKey(t.path)}\n${t.score ?? ''}`;

/** The name Suonatore's own player says it runs in (host/main.cpp): its instrument tracks play as the preview does —
 *  a sung part's instrument silent where its voice sings, once the voice is there (owner's request 2026-12-01). A DAW's
 *  tracks are told the part whole: there the set-up mutes a sung part's instrument track, and the DAW's mixer rules. */
export const OWN_HOST = 'Suonatore Host';

export class Hub {
    private readonly peers = new Set<Peer>();
    private readonly byConn = new Map<Connection, Peer>();
    /** A song being fetched, and whether another change came meanwhile (fetch once more, latest wins). */
    private readonly fetching = new Map<string, { again: boolean }>();
    /** Told when the tracks or what they play change (the status bar); and a transport (L3: the score follows). */
    onTracksChanged: () => void = () => { };
    onTransport: (track: Track, t: Transport) => void = () => { };
    /** A plugin said hello (the DAW it is in: VS Code then knows that DAW is installed). */
    onHello: (plugin: Plugin) => void = () => { };
    /** The sound font the plugins play the parts through (Lily#'s preview's); undefined: none to tell. */
    soundFont: () => string | undefined = () => undefined;
    /** The voices of a song as audio (Lily#'s stems): each a WAV and the score's second it starts at. */
    /** `onRecording`: on the recording's seconds (a score with one, for Suonatore's own player), else the score's. */
    voices: (path: string, score: string | null, onRecording: boolean) => Promise<Voice[]> = async () => [];
    /** Voices being fetched, as songs are (the latest wins). */
    private readonly fetchingVoices = new Map<string, { again: boolean }>();
    /** The voices a voice track has been given, by the song's key and the part it sings: their instrument tracks in
     *  Suonatore's own player are told the part without the notes the voice sings (until then it stands in, whole). */
    private readonly voicesHeard = new Set<string>();
    /** What the preview's mixer hears over a song (Lily#'s heard(); undefined: no preview of it open) — for Suonatore's own
     *  player alone, which has no mixer of its own (Lily#'s request 1, 2026-12-02); a DAW's mixer is the DAW's. */
    heard: (path: string, score: string | null) => Promise<LinkHeard | undefined> = async () => undefined;
    /** A score's recording as the preview plays it (Lily#'s recording(); undefined: on the score's tempo) — for Suonatore's own
     *  player alone (Lily#'s request 11, 2026-12-03): its tracks on the recording's bars, the recording heard on a track of
     *  its own, the voices on its seconds. A DAW plays the score's tempo. */
    recording: (path: string, score: string | null) => Promise<LinkRecording | undefined> = async () => undefined;
    /** The recording's timing each song's own player's tracks were last told (its voices placed by it). */
    private readonly timings = new Map<string, string>();

    private readonly songs: SongSource;
    private readonly token: string;
    private readonly log: (s: string) => void;

    constructor(songs: SongSource, token: string, log: (s: string) => void = () => { }) {
        this.songs = songs;
        this.token = token;
        this.log = log;
    }

    attach(conn: Connection): void {
        const peer: Peer = { conn, version: 0 };
        this.peers.add(peer);
        this.byConn.set(conn, peer);
    }

    detach(conn: Connection): void {
        const peer = this.byConn.get(conn);
        if (!peer) { return; }
        this.byConn.delete(conn);
        this.peers.delete(peer);
        if (peer.track) { this.onTracksChanged(); }
    }

    tracks(): { track: Track; plugin?: Plugin; status?: string; transport?: Transport; transportAt?: number }[] {
        return [...this.peers].filter(p => p.track).map(p => ({ track: p.track!, plugin: p.plugin, status: p.lastStatus, transport: p.transport, transportAt: p.transportAt }));
    }

    async receive(conn: Connection, message: Message): Promise<void> {
        const peer = this.byConn.get(conn);
        if (!peer) { return; }
        if (message.type === 'hello') { return this.hello(peer, message); }
        if (!peer.track) { return this.refuse(peer, `the first message must be a hello, not ${message.type}`); }
        if (message.type === 'transport') {
            const t = transportOf(message);
            if (t) { peer.transport = t; peer.transportAt = Date.now(); this.onTransport(peer.track, t); }
            return;
        }
        this.log(`a message of an unknown type: ${message.type}`);
    }

    /** The sound font changed (Lily#'s setting): every track is told it. */
    soundFontChanged(): void {
        const font = this.soundFont();
        if (!font) { return; }
        for (const p of this.peers) { if (p.track) { p.conn.send({ type: 'sound', soundFont: font }); } }
    }

    /** A song's voices may have changed (Lily#'s onDidChangeStems: sung again after an edit, or a voice the preview sang —
     *  Lily#'s notice 2, 2026-12-02: the instrument standing in for a voice not there yet stops as it comes, owner's report;
     *  asked then, that voice comes from Lily#'s singer's store, not sung again): its voice tracks hear them. */
    async voicesChanged(path: string): Promise<void> {
        const key = pathKey(path);
        const keys = new Set([...this.peers].filter(p => p.track && isVoice(p.track) && pathKey(p.track.path) === key).map(p => songKey(p.track!)));
        await Promise.all([...keys].map(k => this.refreshVoices(k)));
    }

    /** A song may have changed (Lily#'s onDidChangeSong): every track on that file hears what changed. */
    async songChanged(path: string): Promise<void> {
        const key = pathKey(path);
        const keys = new Set([...this.peers].filter(p => p.track && pathKey(p.track.path) === key).map(p => songKey(p.track!)));
        await Promise.all([...keys].map(k => this.refresh(k)));
    }

    /** The preview's mixer changed what it hears of a song (Lily#'s onDidChangeHeard): Suonatore's own player's tracks
     *  are told the parts anew (a sung part's instrument turned on beside its voice plays the sung notes too). */
    async heardChanged(path: string): Promise<void> {
        const key = pathKey(path);
        const keys = new Set([...this.peers].filter(p => p.track && p.plugin?.host.name === OWN_HOST && pathKey(p.track.path) === key).map(p => songKey(p.track!)));
        await Promise.all([...keys].map(k => this.refresh(k)));
    }

    private async hello(peer: Peer, m: Message): Promise<void> {
        if (m.protocol !== PROTOCOL) { return this.refuse(peer, `protocol ${String(m.protocol)} — this Suonatore speaks ${PROTOCOL}`); }
        if (typeof m.token !== 'string' || !sameToken(m.token, this.token)) { return this.refuse(peer, 'the token is not this session\'s'); }
        const t = m.track as Partial<Track> | undefined;
        if (!t || typeof t.path !== 'string' || !t.path || typeof t.part !== 'string' || !t.part || (t.score != null && typeof t.score !== 'string')) {
            return this.refuse(peer, 'a hello without its track: { path, score, part }');
        }
        const p = m.plugin as { name?: unknown; version?: unknown; host?: { name?: unknown; program?: unknown } } | undefined;
        const first = !peer.track;
        peer.track = { path: t.path, score: t.score ?? null, part: t.part };
        peer.plugin = { name: String(p?.name ?? ''), version: String(p?.version ?? ''), host: { name: String(p?.host?.name ?? ''), program: String(p?.host?.program ?? '') } };
        this.onHello(peer.plugin);
        // A new track: what it was told of the old one says nothing.
        peer.lastPart = peer.lastTempo = peer.lastStatus = undefined;
        if (first) {
            peer.conn.send({ type: 'welcome', protocol: PROTOCOL, server: SERVER });
            const font = this.soundFont();
            if (font) { peer.conn.send({ type: 'sound', soundFont: font }); }
        }
        this.onTracksChanged();
        peer.lastAudio = undefined;
        await this.refresh(songKey(peer.track));
        if (isVoice(peer.track)) { await this.refreshVoices(songKey(peer.track)); }
    }

    private async refreshVoices(key: string): Promise<void> {
        const busy = this.fetchingVoices.get(key);
        if (busy) { busy.again = true; return; }
        const state = { again: false };
        this.fetchingVoices.set(key, state);
        try {
            do {
                state.again = false;
                const first = [...this.peers].find(p => p.track && isVoice(p.track) && songKey(p.track) === key);
                if (!first) { return; }
                const { path, score } = first.track!;
                const own = (p: Peer) => p.plugin?.host.name === OWN_HOST;
                const voicePeers = [...this.peers].filter(p => p.track && isVoice(p.track) && songKey(p.track) === key);
                // Suonatore's own player on a recording's bars: its voices on the recording's seconds, placed on its map
                // (the recording's second less the shift); a DAW's on the score's.
                let timing: ReturnType<typeof recordingTiming>;
                if (voicePeers.some(own)) {
                    try { const r = await this.recording(path, score); timing = r ? recordingTiming(r.Bars) : undefined; } catch { timing = undefined; }
                }
                const fetch = async (onRec: boolean): Promise<{ voices: Voice[]; problem?: string }> => {
                    try {
                        const v = await this.voices(path, score, onRec);
                        return { voices: onRec && timing ? v.map(x => ({ ...x, at: x.at - timing!.shift })) : v };
                    } catch (e) { return { voices: [], problem: e instanceof Error ? e.message : String(e) }; }
                };
                const onRec = timing ? await fetch(true) : undefined;
                const onScore = voicePeers.some(p => !own(p) || !timing) ? await fetch(false) : undefined;
                let heardChanged = false;
                // (the tracks as they are now; one come meanwhile is told after its own hello)
                for (const peer of [...this.peers].filter(p => p.track && isVoice(p.track) && songKey(p.track) === key)) {
                    const told = (own(peer) && onRec) || onScore;
                    if (!told) { continue; }
                    const { voices, problem } = told;
                    const name = voiceOf(peer.track!);
                    const v = voices.find(x => x.name === name);
                    const heardKey = `${key}\n${name}`;
                    if (!v) {
                        this.status(peer, 'noVoice', problem ?? `${name}: no voice sings it (is the part sung, and Cantoria installed?)`);
                        heardChanged = this.voicesHeard.delete(heardKey) || heardChanged;
                        continue;
                    }
                    const text = JSON.stringify(v);
                    if (text !== peer.lastAudio) { peer.conn.send({ type: 'audio', version: ++peer.version, file: v.file, at: v.at }); peer.lastAudio = text; }
                    this.status(peer, 'ok', '');
                    if (!this.voicesHeard.has(heardKey)) { this.voicesHeard.add(heardKey); heardChanged = true; }
                }
                // (a voice came or went: its instrument tracks told the part anew — with or without the sung notes)
                if (heardChanged) { await this.refresh(key); }
            } while (state.again);
        } finally {
            this.fetchingVoices.delete(key);
        }
    }

    private refuse(peer: Peer, message: string): void {
        this.log(`refused: ${message}`);
        peer.conn.send({ type: 'error', message });
        peer.conn.close();
        this.detach(peer.conn);
    }

    private async refresh(key: string): Promise<void> {
        const busy = this.fetching.get(key);
        if (busy) { busy.again = true; return; }
        const state = { again: false };
        this.fetching.set(key, state);
        try {
            do {
                state.again = false;
                const peers = [...this.peers].filter(p => p.track && songKey(p.track) === key);
                if (peers.length === 0) { return; }
                const { path, score } = peers[0].track!;
                let song: LinkSong;
                try {
                    song = await this.songs.song(path, score);
                } catch (e) {
                    song = { Error: e instanceof Error ? e.message : String(e) } as LinkSong;
                }
                let heard: LinkHeard | undefined, recording: LinkRecording | undefined;
                if (!song.Error && peers.some(p => p.plugin?.host.name === OWN_HOST)) {
                    try { heard = await this.heard(path, score); } catch (e) { this.log(`what the preview hears: ${e instanceof Error ? e.message : String(e)}`); }
                    try { recording = await this.recording(path, score); } catch (e) { this.log(`the recording: ${e instanceof Error ? e.message : String(e)}`); }
                }
                // Suonatore's own player on the recording's bars (Lily#'s request 11): its map theirs, the notes' quarters kept.
                const own = song.Error ? song : onRecording(song, recording);
                const timing = recording ? recordingTiming(recording.Bars) : undefined;
                // The tracks as they are now: one may have gone, or said hello for another file, meanwhile.
                for (const peer of [...this.peers].filter(p => p.track && songKey(p.track) === key)) {
                    if (peer.plugin?.host.name === OWN_HOST) { this.tell(peer, own, heard, recording, timing?.shift); } else { this.tell(peer, song); }
                }
                // Another timing: the own player's voices placed anew on it.
                const timingText = JSON.stringify(timing ?? null);
                if (peers.some(p => p.plugin?.host.name === OWN_HOST) && !song.Error && (this.timings.get(key) ?? 'null') !== timingText) {
                    this.timings.set(key, timingText);
                    if ([...this.peers].some(p => p.track && isVoice(p.track) && songKey(p.track) === key)) { void this.refreshVoices(key); }
                }
            } while (state.again);
        } finally {
            this.fetching.delete(key);
        }
    }

    private tell(peer: Peer, song: LinkSong, heard?: LinkHeard, recording?: LinkRecording, shift?: number): void {
        if (song.Error) { this.status(peer, 'error', song.Error); return; }
        const tempo = tempoMessage(song), tempoText = JSON.stringify(tempo);
        if (tempoText !== peer.lastTempo) { peer.conn.send(tempo); peer.lastTempo = tempoText; }
        if (isVoice(peer.track!)) { return; }   // (its voice comes from refreshVoices)
        // The recording's track (Suonatore's own player): its WAV, its 0 the recording's — on the map, less the shift. None
        // heard: the host mutes the track (host.ts songMessage).
        if (peer.track!.part === RECORDING_TRACK) {
            if (recording?.File && shift !== undefined) {
                const text = JSON.stringify({ file: recording.File, at: -shift });
                if (text !== peer.lastAudio) { peer.conn.send({ type: 'audio', version: ++peer.version, file: recording.File, at: -shift }); peer.lastAudio = text; }
            }
            this.status(peer, 'ok', '');
            return;
        }
        const part = song.Parts.find(p => p.Name === peer.track!.part);
        if (!part) {
            this.status(peer, 'noPart', `${peer.track!.part}: no such part in this song (${song.Parts.map(p => p.Name).join(', ') || 'none'})`);
            return;
        }
        // Suonatore's own player, the part's voice there: the notes it sings left to it — unless the preview's mixer turned
        // the instrument on beside the voice (Lily#'s request 1: both heard).
        const voiceSings = peer.plugin?.host.name === OWN_HOST && this.voicesHeard.has(`${songKey(peer.track!)}\n${part.Name}`)
            && !(heard?.InstrumentsWithVoices.includes(part.Name) ?? false);
        const body = partBody(part, voiceSings), text = JSON.stringify(body);
        if (text !== peer.lastPart) {
            peer.conn.send({ type: 'part', version: ++peer.version, ...body });
            peer.lastPart = text;
        }
        this.status(peer, 'ok', '');
    }

    private status(peer: Peer, state: string, message: string): void {
        const text = `${state}\n${message}`;
        if (text === peer.lastStatus) { return; }
        // Nothing to say of a track that has been fine from the start.
        if (!(state === 'ok' && peer.lastStatus === undefined)) { peer.conn.send({ type: 'status', state, message }); }
        peer.lastStatus = text;
        this.onTracksChanged();
    }
}

export function tempoMessage(song: LinkSong): Message {
    return {
        type: 'tempo',
        key: song.TempoKey,
        tempo: song.Tempo.map(t => [t.Q, t.Bpm]),
        meters: song.Meters.map(m => [m.Q, m.Num, m.Den]),
        markers: song.Markers.map(m => [m.Q, m.Name]),
        end: song.End,
    };
}

function partBody(p: LinkPart, withoutSung = false) {
    const notes = p.Notes.filter(n => !(withoutSung && n.Sung));
    // The expression map's keyswitches and controller points (docs/expression-design.md): none without one.
    const { switches, ccs } = expressionOf(p, notes);
    return {
        name: p.Name,
        channel: p.Channel,
        program: p.Program,
        muted: p.Muted,
        inScore: p.InScore,
        notes: notes.map(n => [n.Q, n.Len, n.Key, n.Vel, n.Ch, n.Bend]),
        pedals: p.Pedals.map(d => [d.Q, d.Down]),
        ...(switches.length > 0 ? { switches } : {}),
        ...(ccs.length > 0 ? { ccs } : {}),
    };
}

function transportOf(m: Message): Transport | undefined {
    const n = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
    if (typeof m.playing !== 'boolean' || !n(m.q) || !n(m.bpm) || !n(m.num) || !n(m.den) || !n(m.at) || !n(m.lead)) { return undefined; }
    return { playing: m.playing, q: m.q as number, bpm: m.bpm as number, num: m.num as number, den: m.den as number, at: m.at as number,
        lead: Math.max(0, m.lead as number),
        ...(n(m.cycleStart) && n(m.cycleEnd) && (m.cycleEnd as number) > (m.cycleStart as number) ? { cycleStart: m.cycleStart as number, cycleEnd: m.cycleEnd as number } : {}) };
}

function sameToken(a: string, b: string): boolean {
    const x = Buffer.from(a), y = Buffer.from(b);
    return x.length === y.length && timingSafeEqual(x, y);
}
