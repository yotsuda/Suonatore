// What Lily#'s exports give (Lily# docs/daw-link-design.md §4, linkVersion 1): the song of a .lys —
// every part as its notes in quarter notes, with the tempo map a DAW is made to run by.

export const LINK_VERSION = 1;

/** Sung: a voice sings it (a Lily# before it says nothing). Art: the technique it is played with, for a part with an expression
 *  map — one the map has a keyswitch for (`natural`, `legato`, `staccato`, …); null without a map. */
export interface LinkNote { Q: number; Len: number; Key: number; Vel: number; Ch: number; Bend: number; Sung?: boolean; Art?: string | null }
/** A part's expression map (Lily#'s `expression "PLUGIN[/SOUND]" { … }`, owner's decisions 2026-12-01): `velocity` or `cc N`, and
 *  each technique's keyswitch, a MIDI note number. */
export interface LinkExpression { Target: string; Dynamics: string; Keys: Record<string, number> }
/** A line of the score's mix (Lily#'s PlaybackMixLine): kind part / chords / voice / recording / score; its track (a part's
 *  name, a chord track's NAME (chords), a voice's part); its fader in dB, its place −1…1, its switch — null where unwritten. */
export interface LinkMixLine { Kind: string; Name: string; Track?: string | null; Volume?: number | null; Pan?: number | null; On?: boolean | null }
export interface LinkPart {
    Name: string; Channel: number; Program: number | null; Sung: boolean; InScore: boolean; Muted: boolean;
    /** The header's `sound "PLUGIN/SOUND"` (a Lily# before it gives none). */
    Sound?: string | null;
    /** The expression map for its sound (a Lily# before it, or a part with none: none). */
    Expression?: LinkExpression | null;
    /** The dynamics as a curve, for a map that plays them on a controller: the level 0–127 from Q on. */
    Dynamics?: { Q: number; Level: number }[];
    Notes: LinkNote[]; Pedals: { Q: number; Down: boolean }[];
}
export interface LinkSong {
    Parts: LinkPart[];
    Tempo: { Q: number; Bpm: number }[];
    Meters: { Q: number; Num: number; Den: number }[];
    Markers: { Q: number; Name: string }[];
    End: number;
    TempoKey: string;
    /** The score's mix (a Lily# before it gives none). */
    Mix?: LinkMixLine[];
    Error: string | null;
}

/** Where the songs come from: Lily#'s song(), by the file's path and the score's name (null: the first). */
export interface SongSource {
    song(path: string, score: string | null): Promise<LinkSong>;
}
