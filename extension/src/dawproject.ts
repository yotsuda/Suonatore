// The score as a DAWproject (https://github.com/bitwig/dawproject; Cubase Pro and Artist 14.0.20 and later,
// Studio One, Bitwig): one file that, imported, makes a track per part with Suonatore on it — told its part
// through a VST3 preset (its state) — mutes them as the score has it, and carries the tempo map, the meters
// and the section markers (Lily# docs/daw-link-design.md §8; the Cubase Pro trial, 2026-11-29). No notes:
// Suonatore plays them from the score, as edited.

import { VOICE_SUFFIX } from './hub.ts';
import type { LinkSong } from './lily.ts';
import { stateJson } from './reaper.ts';

/** Suonatore's class (plugin/source/entry.cpp), as a VST3 preset and DAWproject name it: 32 hex digits. */
export const SUONATORE_CLASS_ID = '4BBA02668AB941829F1AC85B7FE63F43';
/** Suonatore Capture's (the DAW's sound for Lily#'s MP4: plugin/source/capture.h), put on the master by the import. */
export const CAPTURE_CLASS_ID = '6C1F3A522E7D4B19A0C4D8E351B79F26';

/** A VST3 preset (.vstpreset, public.sdk vstpresetfile.cpp): "VST3", version 1, the class as 32 ASCII
 *  characters, the chunk list's place; the component's state; the list — "List", 1 entry, "Comp" at 48. */
export function vstPreset(classId: string, componentState: Uint8Array): Uint8Array {
    const header = 4 + 4 + 32 + 8;
    const listAt = header + componentState.length;
    const out = Buffer.alloc(listAt + 4 + 4 + (4 + 8 + 8));
    out.write('VST3', 0, 'ascii');
    out.writeInt32LE(1, 4);
    out.write(classId.slice(0, 32).padEnd(32, '0'), 8, 'ascii');
    out.writeBigInt64LE(BigInt(listAt), 40);
    Buffer.from(componentState).copy(out, header);
    out.write('List', listAt, 'ascii');
    out.writeInt32LE(1, listAt + 4);
    out.write('Comp', listAt + 8, 'ascii');
    out.writeBigInt64LE(BigInt(header), listAt + 12);
    out.writeBigInt64LE(BigInt(componentState.length), listAt + 20);
    return out;
}

/** The ZIP's CRC-32 (written here: node:zlib's comes only with newer Node than VS Code may carry). */
const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) { c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; } t[n] = c >>> 0; }
    return t;
})();
export function crc32(data: Uint8Array): number {
    let c = 0xffffffff;
    for (const b of data) { c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8); }
    return (c ^ 0xffffffff) >>> 0;
}

/** A ZIP of the files as they are (stored, not compressed): what a DAWproject is. */
export function zipStored(files: { name: string; data: Uint8Array }[]): Uint8Array {
    const locals: Buffer[] = [], centrals: Buffer[] = [];
    let offset = 0;
    for (const f of files) {
        const name = Buffer.from(f.name, 'utf8'), data = Buffer.from(f.data), crc = crc32(data) >>> 0;
        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6); // UTF-8 names
        local.writeUInt16LE(0, 8); local.writeUInt32LE(0, 10); local.writeUInt32LE(crc, 14);
        local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(name.length, 26); local.writeUInt16LE(0, 28);
        const central = Buffer.alloc(46);
        central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(0x0800, 8);
        central.writeUInt16LE(0, 10); central.writeUInt32LE(0, 12); central.writeUInt32LE(crc, 16);
        central.writeUInt32LE(data.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(name.length, 28);
        central.writeUInt32LE(offset, 42);
        locals.push(local, name, data);
        centrals.push(central, name);
        offset += 30 + name.length + data.length;
    }
    const dir = Buffer.concat(centrals);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
    end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(offset, 16);
    return Buffer.concat([...locals, dir, end]);
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const num = (n: number) => String(Math.round(n * 1e6) / 1e6);

export interface DawProjectTrack { name: string; muted: boolean; state: string }

/** The tracks: each part, a sung part's voice after it (its instrument muted, as the preview has it). The plugin's state
 *  names no part: the track's name is its part, as the plugin reads it from the DAW — a part written in the state wins
 *  over the name, and the tracks named melody2 and bass played each other's part (owner's report 2026-11-29, Cubase Pro:
 *  the presets numbered by place, the parts' order changed by the score, imported again). Renamed, a track plays the
 *  part of its new name. */
export function dawProjectTracks(lys: string, score: string | null, song: LinkSong): DawProjectTrack[] {
    return song.Parts.flatMap(p => [
        { name: p.Name, muted: p.Muted || p.Sung, state: stateJson(lys, score, '') },
        ...(p.Sung ? [{ name: p.Name + VOICE_SUFFIX, muted: p.Muted, state: stateJson(lys, score, '') }] : []),
    ]);
}

/** A preset's file name of its own: the place and the track's name (a file kept from an earlier import is never taken
 *  for another track's). */
export function presetName(i: number, name: string): string {
    return `plugins/suonatore-${i + 1}-${name.replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') || 'track'}.vstpreset`;
}

const CAPTURE_PRESET = 'plugins/suonatore-capture.vstpreset';

/** The score's second at a quarter, by its tempo map (each tempo held to the next). */
export function secondsAt(song: LinkSong, q: number): number {
    let s = 0, from = 0, bpm = song.Tempo[0]?.Bpm ?? 120;
    for (const t of song.Tempo) {
        if (t.Q >= q) { break; }
        if (t.Q > from) { s += (t.Q - from) * 60 / bpm; from = t.Q; }
        bpm = t.Bpm;
    }
    return s + (q - from) * 60 / bpm;
}

export function dawProject(lys: string, score: string | null, song: LinkSong, title: string): Uint8Array {
    const tracks = dawProjectTracks(lys, score, song);
    let id = 0;
    const next = () => `id${id++}`;
    const tempoId = next(), meterId = next();
    const first = song.Tempo[0]?.Bpm ?? 120, meter = song.Meters[0] ?? { Num: 4, Den: 4 };
    const master = next();
    const parts = tracks.map((t, i) => ({ ...t, track: next(), channel: next(), plugin: next(), preset: presetName(i, t.name) }));
    const xml = [
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
        '<Project version="1.0">',
        '  <Application name="Suonatore" version="0.0.1"/>',
        '  <Transport>',
        `    <Tempo max="999.000000" min="20.000000" unit="bpm" value="${num(first)}" id="${tempoId}" name="Tempo"/>`,
        `    <TimeSignature numerator="${meter.Num}" denominator="${meter.Den}" id="${meterId}"/>`,
        '  </Transport>',
        '  <Structure>',
        ...parts.flatMap(p => [
            `    <Track contentType="notes" loaded="true" id="${p.track}" name="${esc(p.name)}">`,
            `      <Channel audioChannels="2" destination="${master}" role="regular" solo="false" id="${p.channel}">`,
            '        <Devices>',
            `          <Vst3Plugin deviceID="${SUONATORE_CLASS_ID}" deviceName="Suonatore" deviceVendor="Yoshifumi Tsuda" deviceRole="instrument" loaded="true" id="${p.plugin}" name="Suonatore">`,
            `            <State path="${p.preset}"/>`,
            '          </Vst3Plugin>',
            '        </Devices>',
            `        <Mute value="${p.muted}" id="${next()}" name="Mute"/>`,
            '      </Channel>',
            '    </Track>',
        ]),
        `    <Track contentType="audio notes" loaded="true" id="${next()}" name="Master">`,
        // Suonatore Capture on the master (owner's request 2026-11-30: Export → MP4 with the DAW's sound, the effect put there by hand
        // until then); it passes the sound through untouched.
        `      <Channel audioChannels="2" role="master" solo="false" id="${master}">`,
        '        <Devices>',
        `          <Vst3Plugin deviceID="${CAPTURE_CLASS_ID}" deviceName="Suonatore Capture" deviceVendor="Yoshifumi Tsuda" deviceRole="analyzer" loaded="true" id="${next()}" name="Suonatore Capture">`,
        `            <State path="${CAPTURE_PRESET}"/>`,
        '          </Vst3Plugin>',
        '        </Devices>',
        '      </Channel>',
        '    </Track>',
        '  </Structure>',
        `  <Arrangement id="${next()}">`,
        `    <Lanes timeUnit="beats" id="${next()}">`,
        ...parts.map(p => `      <Lanes track="${p.track}" id="${next()}"><Clips id="${next()}"/></Lanes>`),
        '    </Lanes>',
        // The markers, the tempo map and the meters at their places in SECONDS (the score's, by its tempo map):
        // Cubase Pro 16 read a tempo point's time as seconds whatever its timeUnit said — the points written in
        // beats (16, 28, 32) landed at 16, 28 and 32 s, bars 11, 16 and 17 instead of 5, 8 and 9 (owner's report
        // 2026-11-29). In seconds, and said so, they land right whichever way they are read.
        ...(song.Markers.length > 0 ? [
            `    <Markers timeUnit="seconds" id="${next()}">`,
            ...song.Markers.map(m => `      <Marker time="${num(secondsAt(song, m.Q))}" name="${esc(m.Name)}"/>`),
            '    </Markers>',
        ] : []),
        `    <TempoAutomation timeUnit="seconds" unit="bpm" id="${next()}">`,
        `      <Target parameter="${tempoId}"/>`,
        ...song.Tempo.map(t => `      <RealPoint time="${num(secondsAt(song, t.Q))}" value="${num(t.Bpm)}" interpolation="hold"/>`),
        '    </TempoAutomation>',
        `    <TimeSignatureAutomation timeUnit="seconds" id="${next()}">`,
        `      <Target parameter="${meterId}"/>`,
        ...song.Meters.map(m => `      <TimeSignaturePoint time="${num(secondsAt(song, m.Q))}" numerator="${m.Num}" denominator="${m.Den}"/>`),
        '    </TimeSignatureAutomation>',
        '  </Arrangement>',
        '  <Scenes/>',
        '</Project>',
    ].join('\n');
    const meta = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<MetaData>\n  <Title>${esc(title)}</Title>\n  <Comment>From ${esc(lys)} by Suonatore (Lily#): the tracks play the score as it is edited.</Comment>\n</MetaData>\n`;
    return zipStored([
        { name: 'metadata.xml', data: Buffer.from(meta, 'utf8') },
        { name: 'project.xml', data: Buffer.from(xml, 'utf8') },
        ...parts.map(p => ({ name: p.preset, data: vstPreset(SUONATORE_CLASS_ID, Buffer.from(p.state, 'utf8')) })),
        { name: CAPTURE_PRESET, data: vstPreset(CAPTURE_CLASS_ID, new Uint8Array(0)) },   // (it keeps no state)
    ]);
}
