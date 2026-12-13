# Changelog

## 0.2.0 — VST3 sounds in Lily#'s stems

Needs Lily# 0.20.0 or later.

- **Lily# 0.20.0's link** (`linkVersion` 2): its audio beside a chart is asked for as `audio()` and comes as `LinkAudio`, and the stems are asked for `withoutAudio`. Lily# 0.19.0 gives version 1, and Suonatore says so instead of playing.
- **The voices stand over the band as they do in Lily#'s preview.** Once a part named a VST3 sound and Suonatore played the score, the voices were very quiet: they played 10 dB down, like the instruments, and sat about 12 dB lower against the band than in the preview. A voice's track now plays the voice as Lily# mixes it, and the sound font's instruments play at Lily#'s own level — in a DAW too: 1 dB lower, and a soft note softer, as Lily#'s synth plays it (velocity 64 is 10 dB under 127, not 6), so the voices stand over a quiet verse as over the chorus. A VST3 sound plays at its own level: one louder than the sound font's instrument (HALion Sonic's Clean Strat Guitar is, most in soft passages) is turned down with the score's `mix`. Suonatore Host keeps its sound under full scale (a limiter at -1 dB, as the preview has).
- **Ctrl+Shift+Up / Down on a part's `sound` goes through the sounds of the part's family alone**: a part whose `midiInstrument` (or instrument) is a bass, the instrument's basses; a guitar, its guitars — read from what each sound says of itself (its General MIDI number, else its MediaBay category, else its name). An instrument with none of that family steps through all its sounds, and says so. The completion inside `sound "…"` offers the same sounds.
- **A bass mapped an octave off plays at the score's pitch.** Many of HALion Sonic's basses — Fingered Music Man, Precision Roundwound and the other bass guitars — sound an octave below the key they are given, as a bass guitar's written part does, so a bass part's G1 was not heard at all. Suonatore knows the octave of each of HALion Sonic's library sounds (measured, and carried with the extension); a bass it does not know is measured the first time it is used — its keys struck unheard for a few seconds — and kept. A bass an octave low has its keys moved up, for that sound alone: the score, its PDF and MIDI, and every other sound are as they were. Other sounds that sound low (an organ's 16', a synth's sub-oscillator) are left as their makers made them. Above the part, a moved sound says so (*+1 octave (measured)*), and another found off says *Sounds an octave low (not moved)*; a click there sets it by hand or measures it again (**Suonatore: Set the Octave of a Part's Sound…**).
- **Lily#'s stems in the parts' VST3 sounds.** A part with a `sound` comes in Lily#'s stems (what Hanamichi and Shosa play) as its VST3 instrument plays it, not in the sound font: Suonatore renders it in a host of its own, faster than real time (a 2-minute song in about 15 seconds), dry as Lily#'s other stems are, and keeps it till the score, its sounds or their octaves change. A part it cannot render is left to Lily#'s sound font, which says why.
- **A part with a short name for the later systems** (`part gtr "Guitar" "Gtr." { … }`) **plays its `sound`**: its header was not read, so Play left it on the sound font and no lens showed above it.
- **A space typed after a part's `sound` opens the list of sounds**, as a quote did (and after `expression`, its instruments).
- **A part going over to its VST3 sound while the score plays is not left silent.** Suonatore Host gives up waiting for the instrument after 5 seconds; those seconds counted the part's rests too, so a sound still loading could have the sound font turned off before it sounded. Now they count only while the sound font plays the part.

## 0.1.0 — the first preview

Needs Lily# 0.19.0 or later.

- **Suonatore Host**: a Lily# score played through your VST3 instruments without a DAW, from the preview's Play. A part's
  `sound "PLUGIN/SOUND"` chooses its instrument and sound; completion lists the sounds at hand; Ctrl+Shift+Up / Down steps
  through them, each heard at once (not over the score while it plays). The instrument's own window; a sound tried there is
  kept for the text; **Keep Every Sound of an Instrument…** goes down its list for you. The score's `mix` (level, place,
  on/off) and the voice of a part a singer sings. The instruments and their state kept beside the score.
- **A note clicked or typed in the text sounds in its part's VST3 instrument** while the host plays that score; the caret on
  a part's `sound "…"` sounds that sound, in what suits it (a bass low, a guitar's chord). Without the host, Lily#'s sound
  font sounds it at once.
- **The lenses above a part** (VST Instrument…, Show, Change…) on a score not saved yet too: pressed, it is saved first.
- **MP4, MP3 and WAV exports** sound the VST3 instruments, as the preview's mixer has them.
- **Expression maps**: `expression "PLUGIN[/SOUND]" [from "….expressionmap"] { … }` — the score's techniques (articulations,
  slurs, tremolo, `@pizz … @arco` and the other technique words, `@tech("…")`) and its dynamics as keyswitches, controllers,
  program changes and channels; Cubase expression maps read as they are. The state sent again where playback starts.
- **DAWs**: a VST3 plugin per track playing its part, the preview following the DAW and its Play playing it. REAPER set up in
  one command (tracks, tempo map, markers, kept as you change them); Cubase through DAWproject and a MIDI Remote script, and
  an MP4's sound captured from Cubase.
