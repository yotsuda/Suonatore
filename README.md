# Suonatore — Lily# scores played through your VST3 instruments

*Suonatore* is Italian for a player, one who sounds an instrument. It plays a [Lily#](https://yotsuda.github.io/LilySharp/)
score through the VST3 instruments you own — on its own, or in your DAW — and an edit made in VS Code is heard at once.

- **Suonatore Host (no DAW needed).** The preview's Play sounds each part through its instrument. A part's header says
  which: `sound "HALion Sonic/Solo Violin"`. Ctrl+Shift+Up / Down on it steps through the saved sounds and lets you hear
  each, completion lists the sounds at hand, and a sound tried in the instrument's own window is kept for the text. The
  score's `mix` sets each line's level and place; a sung part sounds its voice.
- **Expression maps.** `expression "PLUGIN[/SOUND]" { … }` in the score (or a Cubase `.expressionmap` read with `from`)
  turns its techniques — staccato, slurs, tremolo, `@pizz … @arco`, `@tech("…")` — and its dynamics into the keyswitches,
  controllers and program changes an instrument needs.
- **In a DAW.** A VST3 plugin on each track plays its part. REAPER is set up in one command (tracks, tempo map, markers);
  Cubase through DAWproject. The preview follows the DAW, and its Play plays the DAW.

## Status

A prototype, on Windows only. It needs the Lily# extension (its `song()` and `follow()`, `linkVersion` 1). Build and install
it on your PC with `tools/deploy-extension.ps1` (Visual Studio with C++ builds the plugin and the host). The design notes are
in Japanese, in `docs/`.

## License

Copyright (C) 2025-2026 Yoshifumi Tsuda.

Suonatore is free software: you can redistribute it and/or modify it under the terms of the GNU General Public License as
published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version. See
[LICENSE](LICENSE). The third-party code it carries, and their licenses, are listed in
[THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

## Contributing

Bug reports and suggestions are welcome as issues. Pull requests are not accepted for now.

VST is a registered trademark of Steinberg Media Technologies GmbH.
