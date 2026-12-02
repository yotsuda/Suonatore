# Changelog

## Unreleased

- **A note clicked or typed in the text sounds in its part's VST3 instrument** while Suonatore Host plays that score: the
  part's `sound "PLUGIN/SOUND"` sounds the audition, as Ctrl+Shift+Up / Down sounds it. The host is not started for an
  audition; without it, Lily#'s sound font sounds it at once. Needs a Lily# that offers it (its `setAuditioner`).
- **The caret on a part's `sound "…"` sounds that sound**, in what suits it (a bass low, a guitar's chord), as stepping to it
  does — at once, the sound being loaded already.

## 0.1.0 — the first preview

Needs Lily# 0.18.0 or later.

- **Suonatore Host**: a Lily# score played through your VST3 instruments without a DAW, from the preview's Play. A part's
  `sound "PLUGIN/SOUND"` chooses its instrument and sound; completion lists the sounds at hand; Ctrl+Shift+Up / Down steps
  through them, each heard at once (not over the score while it plays). The instrument's own window; a sound tried there is
  kept for the text; **Keep Every Sound of an Instrument…** goes down its list for you. The score's `mix` (level, place,
  on/off) and the voice of a part a singer sings. The instruments and their state kept beside the score.
- **Expression maps**: `expression "PLUGIN[/SOUND]" [from "….expressionmap"] { … }` — the score's techniques (articulations,
  slurs, tremolo, `@pizz … @arco` and the other technique words, `@tech("…")`) and its dynamics as keyswitches, controllers,
  program changes and channels; Cubase expression maps read as they are. The state sent again where playback starts.
- **DAWs**: a VST3 plugin per track playing its part, the preview following the DAW and its Play playing it. REAPER set up in
  one command (tracks, tempo map, markers, kept as you change them); Cubase through DAWproject and a MIDI Remote script, and
  an MP4's sound captured from Cubase.
