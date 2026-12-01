import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import type { LinkSong } from '../src/lily.ts';
import { CAPTURE_CLASS_ID, SUONATORE_CLASS_ID, crc32, dawProject, vstPreset } from '../src/dawproject.ts';

/** The stored files of a ZIP, by their local headers (each checked against its CRC). */
function unzip(b: Uint8Array): Map<string, Buffer> {
    const buf = Buffer.from(b), out = new Map<string, Buffer>();
    for (let i = 0; buf.readUInt32LE(i) === 0x04034b50;) {
        const size = buf.readUInt32LE(i + 18), nameLen = buf.readUInt16LE(i + 26), extra = buf.readUInt16LE(i + 28);
        const name = buf.toString('utf8', i + 30, i + 30 + nameLen), data = buf.subarray(i + 30 + nameLen + extra, i + 30 + nameLen + extra + size);
        assert.equal(crc32(data) >>> 0, buf.readUInt32LE(i + 14), name);
        out.set(name, data);
        i += 30 + nameLen + extra + size;
    }
    return out;
}

const part = (Name: string, Muted = false, Sung = false) => ({ Name, Channel: 0, Program: 0, Sung, InScore: !Muted, Muted, Notes: [], Pedals: [], Sound: null, Expression: null, Dynamics: [] });
const SONG: LinkSong = {
    Parts: [part('melody', false, true), part('bass'), part('extra', true)],
    Tempo: [{ Q: 0, Bpm: 110 }, { Q: 16, Bpm: 80.00008 }], Meters: [{ Q: 0, Num: 4, Den: 4 }, { Q: 24, Num: 3, Den: 4 }],
    Markers: [{ Q: 0, Name: 'A' }, { Q: 16, Name: 'B & C' }], End: 32, TempoKey: 'k', Mix: [], Error: null,
};

describe('the score as a DAWproject (Cubase Pro and Artist)', () => {
    const files = unzip(dawProject('C:\\songs\\book.lys', null, SONG, 'book'));
    const xml = files.get('project.xml')!.toString('utf8');

    it('reckons the ZIP\'s CRC-32 as zip tools do', () => {
        assert.equal(crc32(Buffer.from('The quick brown fox jumps over the lazy dog')), 0x414fa339);
    });

    it('holds the project, its metadata, and a preset per track', () => {
        assert.deepEqual([...files.keys()], ['metadata.xml', 'project.xml', 'plugins/suonatore-1-melody.vstpreset', 'plugins/suonatore-2-melody_voice.vstpreset', 'plugins/suonatore-3-bass.vstpreset', 'plugins/suonatore-4-extra.vstpreset', 'plugins/suonatore-capture.vstpreset']);
        assert.match(files.get('metadata.xml')!.toString('utf8'), /<Title>book<\/Title>/);
    });

    it('puts Suonatore Capture on the master, for the MP4 with the DAW\'s sound', () => {
        assert.match(xml, new RegExp(`<Channel audioChannels="2" role="master" solo="false" id="id\\d+">\\s*<Devices>\\s*<Vst3Plugin deviceID="${CAPTURE_CLASS_ID}" deviceName="Suonatore Capture"[^>]*deviceRole="analyzer"[\\s\\S]*?<State path="plugins/suonatore-capture.vstpreset"/>`));
        assert.equal(files.get('plugins/suonatore-capture.vstpreset')!.toString('latin1', 8, 40), CAPTURE_CLASS_ID);
    });

    it('makes a track per part with Suonatore on it, the voice after its part, muted as the score has it', () => {
        const tracks = [...xml.matchAll(/<Track contentType="notes" loaded="true" id="(id\d+)" name="([^"]+)">[\s\S]*?<Mute value="(true|false)"/g)].map(m => [m[2], m[3]]);
        assert.deepEqual(tracks, [['melody', 'true'], ['melody (voice)', 'false'], ['bass', 'false'], ['extra', 'true']]);
        assert.equal((xml.match(new RegExp(`<Vst3Plugin deviceID="${SUONATORE_CLASS_ID}" deviceName="Suonatore"[^>]*deviceRole="instrument"`, 'g')) ?? []).length, 4);
        assert.match(xml, /<State path="plugins\/suonatore-2-melody_voice\.vstpreset"\/>/);
    });

    it('carries the tempo map, the meters and the markers, in seconds (Cubase reads a tempo point\'s time as seconds)', () => {
        assert.match(xml, /<Tempo [^>]*unit="bpm" value="110" id="(id\d+)" name="Tempo"\/>/);
        const tempoId = /<Tempo [^>]*id="(id\d+)"/.exec(xml)![1];
        // 16 quarters at 110 bpm: 8.727273 s; 8 more at 80.00008: 6 s more.
        assert.match(xml, new RegExp(`<TempoAutomation timeUnit="seconds" unit="bpm" id="id\\d+">\\n      <Target parameter="${tempoId}"/>\\n      <RealPoint time="0" value="110" interpolation="hold"/>\\n      <RealPoint time="8.727273" value="80.00008" interpolation="hold"/>`));
        assert.match(xml, /<TimeSignatureAutomation timeUnit="seconds"[\s\S]*<TimeSignaturePoint time="14.727267" numerator="3" denominator="4"\/>/);
        assert.match(xml, /<Markers timeUnit="seconds"[\s\S]*<Marker time="8.727273" name="B &amp; C"\/>/);
    });

    it('gives each track Suonatore\'s state through a VST3 preset, naming no part: the track\'s name is its part', () => {
        // (owner's report 2026-11-29: a part in the state wins over the track's name, and melody2 and bass played each other's)
        const p = files.get('plugins/suonatore-2-melody_voice.vstpreset')!;
        assert.equal(p.toString('ascii', 0, 4), 'VST3');
        assert.equal(p.readInt32LE(4), 1);
        assert.equal(p.toString('ascii', 8, 40), SUONATORE_CLASS_ID);
        const list = Number(p.readBigInt64LE(40));
        assert.equal(p.toString('ascii', list, list + 4), 'List');
        assert.equal(p.readInt32LE(list + 4), 1);
        assert.equal(p.toString('ascii', list + 8, list + 12), 'Comp');
        const at = Number(p.readBigInt64LE(list + 12)), size = Number(p.readBigInt64LE(list + 20));
        assert.deepEqual(JSON.parse(p.toString('utf8', at, at + size)), { suonatore: 1, path: 'C:\\songs\\book.lys', score: '', part: '', snapshot: null });
        assert.equal(vstPreset(SUONATORE_CLASS_ID, Buffer.from('{}')).length, 48 + 2 + 28);
    });
});
