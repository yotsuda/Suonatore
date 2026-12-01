# Third-party notices

## The plugin's sound

The plugin plays the parts through a sound font with TinySoundFont (`plugin/third_party/tsf.h`),
Copyright (C) 2017-2023 Bernhard Schelling, MIT License (its text is at the top of the file), and reads a
compressed (.sf3) font's samples with stb_vorbis (`plugin/third_party/stb_vorbis.c`) by Sean Barrett,
public domain or MIT License (its text is at the end of the file). Suonatore changed TinySoundFont to keep
a font's samples as 16-bit rather than float (half the memory); the changes are marked `SUONATORE` in the file.
<https://github.com/schellingb/TinySoundFont> <https://github.com/nothings/stb>

## The VST3 SDK

The plugin and the host are built with the Steinberg VST3 SDK, MIT License (`plugin/VST3-SDK-LICENSE.txt` in the package;
the SDK is fetched into `plugin/external/` by the build, not kept in this repository). VST is a registered trademark of
Steinberg Media Technologies GmbH.

## The icon

The icon is the segno of Emmentaler, LilyPond's music font.
Copyright (C) 1997-2023 Han-Wen Nienhuys, Jan Nieuwenhuizen, Werner Lemberg, and the LilyPond
project contributors. The font is dual-licensed; the icon uses it under the SIL Open Font License.
<https://gitlab.com/lilypond/lilypond>
