// What Lily#'s exports give (Lily# docs/daw-link-design.md §4, linkVersion 1): the song of a .lys —
// every part as its notes in quarter notes, with the tempo map a DAW is made to run by.

export const LINK_VERSION = 1;

export interface LinkNote { Q: number; Len: number; Key: number; Vel: number; Ch: number; Bend: number }
export interface LinkPart {
    Name: string; Channel: number; Program: number | null; Sung: boolean; InScore: boolean; Muted: boolean;
    /** The header's `sound "PLUGIN/SOUND"` (a Lily# before it gives none). */
    Sound?: string | null;
    Notes: LinkNote[]; Pedals: { Q: number; Down: boolean }[];
}
export interface LinkSong {
    Parts: LinkPart[];
    Tempo: { Q: number; Bpm: number }[];
    Meters: { Q: number; Num: number; Den: number }[];
    Markers: { Q: number; Name: string }[];
    End: number;
    TempoKey: string;
    Error: string | null;
}

/** Where the songs come from: Lily#'s song(), by the file's path and the score's name (null: the first). */
export interface SongSource {
    song(path: string, score: string | null): Promise<LinkSong>;
}
