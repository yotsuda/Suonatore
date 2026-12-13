// `suonatore-host --measure PLUGIN UID` (pitch.h): the sounds named on stdin, one .vstpreset a line, each read into the
// instrument and its keys struck unheard, what each sounds told on stdout — one JSON line a sound:
//   {"file":…, "keys":[[key, the MIDI key it sounded (with cents) or null, its loudest sample], …], "ms":…}
// or {"file":…, "error":…}. No sound card: the instrument is played here, as fast as the time it takes to load lets it.
#pragma once

#include <string>

namespace suonatore::host {

int measureSounds (const std::string& pluginPath, const std::string& uid);

} // namespace suonatore::host
