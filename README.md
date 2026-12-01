# Suonatore Instrument Player — Lily# scores played through your VST3 instruments

*Suonatore* is Italian for a player, one who sounds an instrument. It plays a [Lily#](https://yotsuda.github.io/LilySharp/)
score through the VST3 instruments you own — on its own, or in your DAW — and an edit made in VS Code is heard at once.

**A preview, on Windows (x64) only.**

## What it does

- **Your instruments, no DAW needed.** Write a part's instrument and sound in its header — `sound "HALion Sonic/Solo Violin"`
  — and the Lily# preview's Play sounds the part through it. Typing `sound "` lists the sounds at hand; Ctrl+Shift+Up / Down
  on it steps through them, and each is heard as you go, during playback too. A sound tried in the instrument's own window
  is kept for the text (*Show* above the part). The score's `mix` sets each line's level and place, and a part a singer
  sings sounds its voice.
- **Every sound of an instrument at hand.** **Suonatore: Keep Every Sound of an Instrument…** goes down the list in the
  instrument's window for you: double-click its first sound, and leave the keyboard and the window to it — Down and Enter
  are typed for you, and each sound is kept (never into another window: if one comes in front, a click on the list's row
  goes on). [The guide](https://yotsuda.github.io/LilySharp/instruments.html#keep) has it step by step.
- **Expression maps.** `expression "HALion Sonic/Solo Violin" { natural key C0  staccato key D0  pizz key E0 }` in the score —
  or a Cubase `.expressionmap` read with `from "….expressionmap"` — turns the score's techniques (staccato, slurs, tremolo,
  `@pizz … @arco`, `@conSord`, `@tech("…")`) and its dynamics into the keyswitches, controllers and program changes the
  instrument needs.
- **Your DAW.** A VST3 plugin on each track plays its part. **Suonatore: Set Up the DAW for This Score** prepares REAPER in
  one command (tracks, the tempo map, markers); Cubase opens a DAWproject. The preview follows the DAW, and its Play plays
  the DAW.

## What you need

- Windows 10 or 11, x64.
- The [Lily#](https://marketplace.visualstudio.com/items?itemName=yotsuda.lilysharp) extension (installed with this one).
- VST3 instruments and their sounds. Steinberg's HALion Sonic player is free, but brings no sounds of its own: its factory
  library comes with Cubase and Dorico, and a few instruments for it are free to download. Without an instrument, the parts
  play Lily#'s sound font.
- For Cubase played from the preview: [loopMIDI](https://www.tobias-erichsen.de/software/loopmidi.html) with a port named
  `Suonatore`.

## What it puts on your PC

- **The plugin**, `Suonatore.vst3`, into your own VST3 folder (`%LOCALAPPDATA%\Programs\Common\VST3`), when it starts and its
  copy is newer — where a DAW finds it.
- **A Cubase MIDI Remote script** (`Documents\Steinberg\Cubase\MIDI Remote\Driver Scripts\Local\Suonatore`), only on a PC
  where Cubase has made its folders: Cubase's transport played from the preview.
- **A score's instruments and their state**, in `<score>.suonatore\` beside the `.lys`; **sounds you keep**, as `.vstpreset`
  files in `Documents\VST3 Presets\<maker>\<instrument>` (a sound only heard goes into its `Heard` folder).
- **Logs and sessions** in `%LOCALAPPDATA%\Suonatore`.

It talks only to itself and your DAW, on this PC (127.0.0.1). It sends nothing over the network.

## Building from source

Visual Studio with C++ (it carries CMake) and Node.js. `tools/pack-extension.ps1` builds the plugin and the host, runs their
tests and the extension's, and packs the `.vsix`; `tools/deploy-extension.ps1` installs it into this PC's VS Code. The design
notes are in Japanese, in `docs/`.

## License

Copyright (C) 2025-2026 Yoshifumi Tsuda.

Suonatore is free software: you can redistribute it and/or modify it under the terms of the GNU General Public License as
published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version. See
[LICENSE](LICENSE). The third-party code it carries, and their licenses, are listed in
[THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

## Contributing

Bug reports and suggestions are welcome as [issues](https://github.com/yotsuda/Suonatore/issues). Pull requests are not
accepted for now.

VST is a registered trademark of Steinberg Media Technologies GmbH.
