// The plugin's factory: one class, an instrument (it plays a part as MIDI to the instrument after it).
#include "plugin.h"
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

END_FACTORY
