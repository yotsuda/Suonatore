// The preview's Play in Cubase (owner's request 2026-11-30): Cubase takes no script from outside, nor (in 16) MIDI Machine
// Control as set up; a MIDI Remote script of ours does — it takes MIDI on a virtual port (loopMIDI) and plays, stops,
// sets the project cursor and the cycle (tried in Cubase Pro 16, Lab p1426/cubase-mmc: all four took). Suonatore puts the
// script where Cubase looks for a user's, sends to the port (midiOut.ts), and is the player Lily#'s setDawPlayer takes.
// The port is one of its own, "Suonatore" (made in loopMIDI by the user; the setting suonatore.cubase.midiPort).
// Cubase cannot be told to stop at a place: A-B played once is stopped by Suonatore when the place heard reaches B.

import * as fs from 'node:fs';
import * as path from 'node:path';
import type { LinkSong } from './lily.ts';

/** The MIDI the script takes (channel 16): Play, Stop, the cycle on/off; SysEx F0 7D 53 <what> 00 <ASCII time> F7 sets
 *  what (1 the project cursor, 2 the left locator, 3 the right) to a time as the primary display writes it. */
export const BRIDGE = { play: 20, stop: 21, cycle: 22 } as const;

/** The virtual port's name by default: a port of its own, named for us (owner's request 2026-11-30 — one named "loopMIDI"
 *  took any loopMIDI port, and with it MIDI meant for something else). */
export const DEFAULT_PORT = 'Suonatore';

/** The script, finding its port by (part of) its name. */
export const bridgeScript = (port: string): string => `// Suonatore Bridge: the Lily# preview's Play, Stop and A-B in Cubase, through a virtual MIDI port (written by
// Suonatore DAW Bridge; written again when it changes — edits here are lost).
//   CC 20 (channel 16) 127: Play   CC 21: Stop   CC 22 127/0: Cycle on/off
//   SysEx F0 7D 53 <what> <display> <ASCII time> F7 — what 1: the project cursor, 2: the left locator, 3: the right
var midiremote_api = require('midiremote_api_v1');

var deviceDriver = midiremote_api.makeDeviceDriver('Suonatore', 'Bridge', 'Yoshifumi Tsuda');
var midiInput = deviceDriver.mPorts.makeMidiInput();
var midiOutput = deviceDriver.mPorts.makeMidiOutput();
deviceDriver.makeDetectionUnit().detectPortPair(midiInput, midiOutput)
    .expectInputNameContains(${JSON.stringify(port)})
    .expectOutputNameContains(${JSON.stringify(port)});

var surface = deviceDriver.mSurface;
function button(x, cc) {
    var b = surface.makeButton(x, 0, 1, 1);
    b.mSurfaceValue.mMidiBinding.setInputPort(midiInput).bindToControlChange(15, cc);
    return b;
}
var play = button(0, ${BRIDGE.play});
var stop = button(1, ${BRIDGE.stop});
var cycle = button(2, ${BRIDGE.cycle});

var page = deviceDriver.mMapping.makePage('Suonatore');
var transport = page.mHostAccess.mTransport;
page.makeValueBinding(play.mSurfaceValue, transport.mValue.mStart);
page.makeValueBinding(stop.mSurfaceValue, transport.mValue.mStop);
page.makeValueBinding(cycle.mSurfaceValue, transport.mValue.mCycleActive);

var mapping = null;
page.mOnActivate = function (activeDevice, activeMapping) { mapping = activeMapping; };

midiInput.mOnSysex = function (activeDevice, message) {
    if (message.length < 6 || message[1] !== 0x7D || message[2] !== 0x53 || !mapping) return;
    var what = message[3];
    var display = message[4] === 1 ? transport.mTimeDisplay.mSecondary : transport.mTimeDisplay.mPrimary;
    var text = '';
    for (var k = 5; k < message.length - 1; k++) text += String.fromCharCode(message[k]);
    var target = what === 1 ? display.mTransportLocator : what === 2 ? display.mCycleLocatorLeft : display.mCycleLocatorRight;
    target.setTime(mapping, text);
};
`;

/** The Documents folders Cubase has made its own in (Documents\\Steinberg\\Cubase): the profile's, OneDrive's. */
export function documentsFolders(env: NodeJS.ProcessEnv = process.env): string[] {
    const home = env.USERPROFILE ?? '';
    const candidates = [path.join(home, 'Documents'), path.join(home, 'OneDrive', 'Documents'), ...(env.OneDrive ? [path.join(env.OneDrive, 'Documents')] : [])];
    return [...new Set(candidates)].filter(d => home !== '' && fs.existsSync(path.join(d, 'Steinberg', 'Cubase')));
}

/** Where Cubase looks for a user's MIDI Remote script, and the file of ours there. */
export function bridgeFile(documents: string): string {
    return path.join(documents, 'Steinberg', 'Cubase', 'MIDI Remote', 'Driver Scripts', 'Local', 'Suonatore', 'Bridge', 'Suonatore_Bridge.js');
}

/** Puts the script there unless it is there as it is; whether it was written. */
export function installBridge(documents: string, port: string = DEFAULT_PORT): boolean {
    const file = bridgeFile(documents);
    const script = bridgeScript(port);
    try {
        if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === script) { return false; }
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, script, 'utf8');
        return true;
    } catch {
        return false;
    }
}

/** A quarter as Cubase's Bars+Beats display writes it: "bar. beat. sixteenth. tick" (all from 1 but the tick, 120 to
 *  the sixteenth), the bars counted by the song's meters as the DAW has them (a pickup a short bar of its own). */
export function barsBeats(song: LinkSong, q: number): string {
    const meters = song.Meters.length > 0 ? song.Meters : [{ Q: 0, Num: 4, Den: 4 }];
    let bar = 1, from = 0, len = 4, beat = 1;
    for (const m of meters) {
        if (m.Q > q + 1e-9) { break; }
        bar += Math.round((m.Q - from) / len);
        from = m.Q;
        len = m.Num * 4 / m.Den;
        beat = 4 / m.Den;
    }
    const inBars = Math.floor((q - from) / len + 1e-9);
    bar += inBars;
    let rest = q - from - inBars * len;
    const b = Math.floor(rest / beat + 1e-9);
    rest -= b * beat;
    const s = Math.floor(rest / 0.25 + 1e-9);
    const tick = Math.max(0, Math.round((rest - s * 0.25) * 480));
    return `${bar}. ${b + 1}. ${s + 1}. ${String(tick).padStart(3, ' ')}`;
}

/** The messages for the script. */
export const press = (cc: number): number[][] => [[0xbf, cc, 127], [0xbf, cc, 0]];
export const cycleOn = (on: boolean): number[][] => [[0xbf, BRIDGE.cycle, on ? 127 : 0]];
export function setTime(what: 1 | 2 | 3, text: string): number[] {
    return [0xf0, 0x7d, 0x53, what, 0, ...[...text].map(c => c.charCodeAt(0) & 0x7f), 0xf7];
}

/** The player's messages for Play from q to `to` (null: the end), turning there with `repeat`: the cycle A..B and on, or
 *  off; the cursor to q; Play (`move`: false, the loop button turned — the cycle alone). */
export function playMessages(song: LinkSong, q: number, to: number | null, repeat: boolean, move = true): number[][] {
    const out: number[][] = [];
    if (to !== null && to > q && repeat) {
        out.push(setTime(2, barsBeats(song, q)), setTime(3, barsBeats(song, to)), ...cycleOn(true));
    } else {
        out.push(...cycleOn(false));
    }
    if (move) { out.push(setTime(1, barsBeats(song, q)), ...press(BRIDGE.play)); }
    return out;
}
