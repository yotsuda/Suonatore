// The plugin's factory: two classes — Suonatore, an instrument (it plays a part, as sound and as MIDI to the
// instrument after it), and Suonatore Capture, an effect for the DAW's output (it writes the DAW's sound for Lily#'s
// MP4: capture.h).
#include "plugin.h"
#include "capturePlugin.h"
#include "version.h"

#include "public.sdk/source/main/pluginfactory.h"
#include "pluginterfaces/vst/ivstaudioprocessor.h"

using namespace Steinberg;
using namespace Steinberg::Vst;

BEGIN_FACTORY_DEF ("Yoshifumi Tsuda", "https://yotsuda.github.io/LilySharp/", "")

	DEF_CLASS2 (INLINE_UID (0x4BBA0266, 0x8AB94182, 0x9F1AC85B, 0x7FE63F43),
	            PClassInfo::kManyInstances,
	            kVstAudioEffectClass,
	            "Suonatore",
	            0, // one component: processor and controller together
	            PlugType::kInstrument,
	            SUONATORE_VERSION,
	            kVstVersionString,
	            suonatore::Plugin::createInstance)

	DEF_CLASS2 (INLINE_UID (0x6C1F3A52, 0x2E7D4B19, 0xA0C4D8E3, 0x51B79F26),
	            PClassInfo::kManyInstances,
	            kVstAudioEffectClass,
	            "Suonatore Capture",
	            0,
	            PlugType::kFxAnalyzer,
	            SUONATORE_VERSION,
	            kVstVersionString,
	            suonatore::CapturePlugin::createInstance)

END_FACTORY
