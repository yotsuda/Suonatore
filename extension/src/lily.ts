// What Lily#'s exports give (Lily# docs/daw-link-design.md §4, linkVersion 1): the song of a .lys —
// every part as its notes in quarter notes, with the tempo map a DAW is made to run by.

export const LINK_VERSION = 1;

/** Sung: a voice sings it. Slot: the sound of its part's expression map it is played with (an index into the map's Slots); null
 *  without a map, or where no sound fits. */
export interface LinkNote { Q: number; Len: number; Key: number; Vel: number; Ch: number; Bend: number; Sung: boolean; Slot: number | null }
/** A sound of an expression map: what calls it up, each a MIDI message [status, data1, data2] (0x90 a keyswitch, 0xB0 a controller,
 *  0xC0 a program change), and the channel it moves the notes to (null: the part's — Lily# has moved the notes already). */
export interface LinkSlot { Name: string; Actions: number[][]; Channel: number | null }
/** A part's expression map (Lily#'s `expression "PLUGIN[/SOUND]" [from "….expressionmap"] { … }`, owner's decisions 2026-12-01):
 *  `velocity` or `cc N`, and its sounds; Problem: what went wrong reading its Cubase file (null: nothing). */
export interface LinkExpression { Target: string; Dynamics: string; Slots: LinkSlot[]; Problem: string | null }
/** A line of the score's mix (Lily#'s PlaybackMixLine): kind part / chords / voice / recording / score; its track (a part's
 *  name, a chord track's NAME (chords), a voice's part); its fader in dB, its place −1…1, its switch — null where unwritten. */
export interface LinkMixLine { Kind: string; Name: string; Track?: string | null; Volume?: number | null; Pan?: number | null; On?: boolean | null }
export interface LinkPart {
    Name: string; Channel: number; Program: number | null; Sung: boolean; InScore: boolean; Muted: boolean;
    /** The header's `sound "PLUGIN/SOUND"` (null: none). */
    Sound: string | null;
    /** The expression map for its sound (null: none). */
    Expression: LinkExpression | null;
    /** The dynamics as a curve, for a map that plays them on a controller: the level 0–127 from Q on. */
    Dynamics: { Q: number; Level: number }[];
    Notes: LinkNote[]; Pedals: { Q: number; Down: boolean }[];
}
export interface LinkSong {
    Parts: LinkPart[];
    Tempo: { Q: number; Bpm: number }[];
    Meters: { Q: number; Num: number; Den: number }[];
    Markers: { Q: number; Name: string }[];
    End: number;
    TempoKey: string;
    /** The score's mix. */
    Mix: LinkMixLine[];
    Error: string | null;
}

/** A line as the preview's mixer hears it (Lily#'s linkHeard.ts): a part's instrument (a chord track's `NAME (chords)` too),
 *  a voice (Name: the part it sings), the score whole; whether it sounds, its gain and that in dB (null: silent), its place. */
export interface LinkHeardLine { Kind: 'part' | 'voice' | 'score'; Name?: string; On: boolean; Gain: number; Volume: number | null; Pan: number }
/** What the preview of a score hears (Lily#'s heard(), docs/daw-link-design.md §4.1): its mixer laid over the score's mix, by
 *  the rule the preview and the exports read it by; and the sung parts whose instrument the mixer turned on beside the voice. */
export interface LinkHeard { Lines: LinkHeardLine[]; InstrumentsWithVoices: string[] }

/** A score with a recording, as the preview plays it (Lily#'s recording(), request 11, 2026-12-03): on the recording's bars —
 *  each of the score's bar lines (Q, quarters) at the recording's second (T); a Q between two of them at the straight line's
 *  T, before the first and after the last at that bar's speed. File: the recording as the preview now renders it (a WAV, its
 *  0 the recording's 0), null when it is not heard (Bars still given: the timing stands). */
export interface LinkRecording { File: string | null; On: boolean; Gain: number; Volume: number | null; Pan: number; Bars: { Q: number; T: number }[] }

/** Where the songs come from: Lily#'s song(), by the file's path and the score's name (null: the first). */
export interface SongSource {
    song(path: string, score: string | null): Promise<LinkSong>;
}
