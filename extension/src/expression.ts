// A part's expression map played (docs/expression-design.md, owner's decisions 2026-12-01): Lily# gives each note its technique
// and the dynamics as a curve; here they become what the plugin sends the sound — a keyswitch note where the technique changes,
// and the points of the dynamics' controller. The plugin plays them, and sends again the keyswitch and the controller's value
// standing where a playback starts in the middle (a seek, a loop, a start).

import type { LinkNote, LinkPart } from './lily.ts';

/** How far before its note a keyswitch is struck, in quarter notes (1/64 of a beat: 8 ms at 120 bpm). */
export const SWITCH_LEAD = 1 / 64;

/** The keyswitches [q, key] and the controller's points [q, controller, value] of a part's notes; none without a map. */
export function expressionOf(p: LinkPart, notes: LinkNote[]): { switches: [number, number][]; ccs: [number, number, number][] } {
    const map = p.Expression;
    if (!map) { return { switches: [], ccs: [] }; }
    const switches: [number, number][] = [];
    let last: number | undefined;
    let before = -Infinity;     // where the note before this one is struck
    let here = -Infinity;       // where this one's chord is struck
    for (const n of [...notes].sort((a, b) => a.Q - b.Q)) {
        // Notes struck together (a chord) play one technique: the first one's.
        if (n.Q === here) { continue; }
        before = here;
        here = n.Q;
        const key = n.Art ? map.Keys[n.Art] : undefined;
        if (key === undefined || key === last) { continue; }
        // Just before the note, and after the note before it is struck (nor before the start).
        switches.push([Math.max(0, before, n.Q - SWITCH_LEAD), key]);
        last = key;
    }
    const cc = /^cc (\d+)$/.exec(map.Dynamics);
    const ccs: [number, number, number][] = cc
        ? (p.Dynamics ?? []).map(d => [Math.max(0, d.Q - SWITCH_LEAD), Number(cc[1]), Math.max(0, Math.min(127, Math.round(d.Level)))])
        : [];
    return { switches, ccs };
}
