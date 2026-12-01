import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import type { LinkSong } from '../src/lily.ts';
import { DEFAULT_INSTRUMENT, lua, reaperSetupScript, stateJson } from '../src/reaper.ts';

const part = (Name: string, Muted = false, Sung = false) => ({ Name, Channel: 0, Program: 0, Sung, InScore: !Muted, Muted, Notes: [], Pedals: [], Sound: null, Expression: null, Dynamics: [] });
const SONG: LinkSong = {
    Parts: [part('melody', false, true), part('bass'), part('extra', true)],
    Tempo: [{ Q: 0, Bpm: 120 }, { Q: 3, Bpm: 80 }, { Q: 4, Bpm: 120 }],
    Meters: [{ Q: 0, Num: 4, Den: 4 }, { Q: 8, Num: 3, Den: 4 }],
    Markers: [{ Q: 0, Name: 'A' }, { Q: 8, Name: 'B "two"' }],
    End: 11, TempoKey: 'k', Mix: [], Error: null,
};

describe('the REAPER set-up script (Lily# docs/daw-link-design.md §8)', () => {
    const script = reaperSetupScript({ path: 'C:\\songs\\book.lys', score: null, song: SONG, instrument: DEFAULT_INSTRUMENT, title: 'book' });

    it('puts Suonatore Capture on the master once, for the MP4 with REAPER\'s sound', () => {
        assert.match(script, /local CAPTURE = "VST3: Suonatore Capture \(Yoshifumi Tsuda\)"/);
        assert.match(script, /local master = reaper\.GetMasterTrack\(proj\)\nif findFx\(master, "VST3: Suonatore Capture"\) < 0 and reaper\.TrackFX_AddByName\(master, CAPTURE, false, -1\) < 0 then missing\[#missing \+ 1\] = "Suonatore Capture" end/);
    });

    it('gives each part a track with its state and its default mute', () => {
        // A sung part: its instrument muted, its voice on a track of its own after it.
        assert.match(script, /\{ name = "melody", muted = true, voice = false, state = .*\},\n  \{ name = "melody \(voice\)", muted = false, voice = true, state = "\{\\"suonatore\\":1,.*\\"part\\":\\"melody \(voice\)\\"/);
        assert.match(script, /\{ name = "bass", muted = false, voice = false, state = /);
        assert.match(script, /\{ name = "melody", muted = true, voice = false, state = "\{\\"suonatore\\":1,\\"path\\":\\"C:\\\\\\\\songs\\\\\\\\book\.lys\\",\\"score\\":\\"\\",\\"part\\":\\"melody\\",\\"snapshot\\":null\}" \},/);
        assert.match(script, /\{ name = "extra", muted = true, voice = false, /);
        // Suonatore sounds itself: no instrument by default; the ReaSynth an earlier set-up put there goes.
        assert.match(script, /local INSTRUMENT = ""\nlocal OLD_INSTRUMENT = "VSTi: ReaSynth \(Cockos\)"/);
        assert.match(script, /if n == OLD_INSTRUMENT and INSTRUMENT ~= OLD_INSTRUMENT then reaper\.TrackFX_Delete\(track, i\) end/);
        // An instrument after it: Suonatore's Sound (its parameter 0) off; none: on.
        assert.match(script, /reaper\.TrackFX_SetParam\(track, fx, 0, after and 0 or 1\)/);
        assert.match(script, /reaper\.SetMediaTrackInfo_Value\(track, "B_MUTE", p\.muted and 1 or 0\)/);
        assert.match(script, /TrackFX_SetNamedConfigParm\(track, fx, "vst_chunk", chunkOf\(p\.state\)\)/);
    });

    it('writes the tempo and the meters in one list by place, 0 where a row does not change one', () => {
        assert.match(script, /\{ 0, 120, 4, 4 \},\n  \{ 3, 80, 0, 0 \},\n  \{ 4, 120, 0, 0 \},\n  \{ 8, 0, 3, 4 \},/);
        assert.match(script, /\{ 8, "B \\"two\\"" \},/);
    });

    it('is one undo step, and says what it did', () => {
        assert.match(script, /reaper\.Undo_BeginBlock\(\)/);
        assert.match(script, /reaper\.Undo_EndBlock\("Suonatore: ready for book", -1\)/);
        assert.match(script, /reaper\.ShowConsoleMsg\(msg\)/);
    });

    it('quotes any text as Lua reads it back', () => {
        assert.equal(lua('a"b\\c\nü'), '"a\\"b\\\\c\\010\\195\\188"');
        assert.equal(stateJson('x.lys', 'Full', 'p'), '{"suonatore":1,"path":"x.lys","score":"Full","part":"p","snapshot":null}');
    });
});
