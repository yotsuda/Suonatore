// A part's expression map played (docs/expression-design.md, owner's decisions 2026-12-01): Lily# gives each note the sound of
// the map it plays (its Slot) and the dynamics as a curve; here they become what the plugin sends the instrument — where the sound
// changes, the MIDI that calls it up (keyswitches, controllers, a program change), and the points of the dynamics' controller.
// The plugin plays them, and sends again the sound's MIDI and the controller's value standing where a playback starts in the
// middle (a seek, a loop, a start).

import type { LinkNote, LinkPart } from './lily.ts';

/** How far before its note a sound is called up, in quarter notes (1/64 of a beat: 8 ms at 120 bpm). */
export const SWITCH_LEAD = 1 / 64;

/** One change of sound: where, and the MIDI messages [status, data1, data2] that call it up, on the channel they go on. */
export type Switch = [number, number[][]];

/** The changes of sound [q, messages] and the controller's points [q, controller, value] of a part's notes; none without a map. */
export function expressionOf(p: LinkPart, notes: LinkNote[]): { switches: Switch[]; ccs: [number, number, number][] } {
    const map = p.Expression;
    if (!map) { return { switches: [], ccs: [] }; }
    const switches: Switch[] = [];
    let last: number | undefined;
    let before = -Infinity;     // where the note before this one is struck
    let here = -Infinity;       // where this one's chord is struck
    for (const n of [...notes].sort((a, b) => a.Q - b.Q)) {
        // Notes struck together (a chord) play one sound: the first one's.
        if (n.Q === here) { continue; }
        before = here;
        here = n.Q;
        const slot = n.Slot ?? undefined;
        if (slot === undefined || slot === last || !map.Slots[slot]) { continue; }
        last = slot;
        const sound = map.Slots[slot];
        // On the channel the notes play on (the sound's, where it moves them).
        const ch = sound.Channel ?? n.Ch;
        const messages = sound.Actions.filter(a => a.length >= 3).map(a => [(a[0] & 0xF0) | (ch & 15), a[1], a[2]]);
        if (messages.length === 0) { continue; }
        // Just before the note, and after the note before it is struck (nor before the start).
        switches.push([Math.max(0, before, n.Q - SWITCH_LEAD), messages]);
    }
    const cc = /^cc (\d+)$/.exec(map.Dynamics);
    const ccs: [number, number, number][] = cc
        ? (p.Dynamics ?? []).map(d => [Math.max(0, d.Q - SWITCH_LEAD), Number(cc[1]), Math.max(0, Math.min(127, Math.round(d.Level)))])
        : [];
    return { switches, ccs };
}
