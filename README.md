# Suonatore DAW Player — Lily# for your DAW

*Suonatore* is Italian for a player, one who sounds an instrument. In each track of your DAW, a
Suonatore reads its part of a [Lily#](https://yotsuda.github.io/LilySharp/) score and plays it through
the instrument you chose: press play in the DAW, and an edit made in VS Code is heard at once.

- **Suonatore: Set Up REAPER for This Score** makes a track for each part with the plugin and an
  instrument on it, mutes the parts the score leaves out, and writes the score's tempo map and section
  markers. Run it again after the score changes: it keeps your tracks and the instruments you chose.
- While the DAW plays, the score's preview lights the notes where it is playing, and the status bar tells
  you when the DAW's tempo differs from the score's.
- A saved project keeps each part's notes, so it plays even when VS Code is closed.

A prototype on Windows, checked in REAPER; Cubase is next. It needs the Lily# extension (its `song()` and
`follow()`, `linkVersion` 1). Build and install it on this PC with `tools/deploy-extension.ps1` (Visual
Studio with C++ builds the plugin). The design is in Japanese: `docs/DESIGN.md` here, and
`docs/daw-link-design.md` in the Lily# repository.
