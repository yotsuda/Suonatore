// A VST3 plugin the host runs (docs/host-design.md): Suonatore itself, or the instrument after it. Made, set up and
// torn down on the main thread; `process` on the device's thread.
#pragma once

#include <memory>
#include <string>
#include <vector>

#include "public.sdk/source/vst/hosting/eventlist.h"
#include "public.sdk/source/vst/hosting/module.h"
#include "public.sdk/source/vst/hosting/parameterchanges.h"
#include "public.sdk/source/vst/hosting/plugprovider.h"
#include "public.sdk/source/vst/hosting/processdata.h"
#include "pluginterfaces/gui/iplugview.h"
#include "pluginterfaces/vst/ivstaudioprocessor.h"
#include "pluginterfaces/vst/ivsteditcontroller.h"
#include "pluginterfaces/vst/ivstprocesscontext.h"

#include "transport.h"

namespace suonatore::host {

/** An instrument the machine has: its file, its class, its name. */
struct InstrumentInfo
{
	std::string path, uid, name, vendor;
	std::string categories;   // its VST3 sub-categories, as it says them ("Instrument|Drum", "Instrument|Sampler", …)
};

/** The modules loaded so far, by path (each read once: a scan and a load share it). */
VST3::Hosting::Module::Ptr moduleAt (const std::string& path, std::string& error);

/** A saved sound: its name (the file's, without .vstpreset) and its file. */
struct PresetInfo
{
	std::string name, file;
};

/** The .vstpreset files of the class `presetClass` in the places VST3 keeps them for this user and for all (Documents,
 *  AppData, ProgramData: each `VST3 Presets` folder, any depth), by name; the user's own first where two share one. */
std::vector<PresetInfo> presetsOf (const std::string& presetClass);
/** Where a new sound of this plugin goes: Documents\VST3 Presets\VENDOR\PLUGIN (as the VST3 SDK says). */
std::string presetFolder (const std::string& vendor, const std::string& plugin);

/** Every module let go (each told it is unloaded: a plugin's DLL left loaded at the process's end crashed it). */
void releaseModules ();

/** Every VST3 instrument in the places Windows keeps them (Suonatore left out). */
std::vector<InstrumentInfo> scanInstruments (std::vector<std::string>& problems);

class Plug : public Steinberg::Vst::IComponentHandler
{
public:
	/** The class `uid` in `path` (empty uid: the first instrument there); null (and `error`) when it cannot be made. */
	static std::unique_ptr<Plug> load (const std::string& path, const std::string& uid, double rate, int maxBlock, std::string& error);
	~Plug ();
	/** How every plugin loaded from now on is told it is processed: kRealtime (a sound card's), or kOffline (a host that renders
	 *  stems as fast as it can, `--offline`: a sampler then reads what it plays before it plays it). */
	static inline Steinberg::int32 processMode = Steinberg::Vst::kRealtime;

	const std::string& name () const { return className; }
	const std::string& path () const { return modulePath; }
	const std::string& vendor () const { return vendorName; }
	std::string uid () const;

	/** The component's state, then the controller's (empty: none). */
	bool getState (std::string& component, std::string& controller);
	void setState (const std::string& component, const std::string& controller);

	/** One block: `time` told, `events` in (copied), the audio written into its own buffers. */
	void process (const BlockTime& time, double rate, int samples);
	Steinberg::Vst::EventList& eventsIn () { return inEvents; }
	Steinberg::Vst::EventList& eventsOut () { return outEvents; }
	/** The first output's left and right (null: none). */
	float* left () const;
	float* right () const;
	/** A MIDI controller on a channel (0–15) sent to the parameter the instrument maps it to there (VST3 takes no controllers as
	 *  events). */
	void controller (int channel, int number, int value, int offset);

	/** Its class as a preset file names it (the 32 hex digits of a .vstpreset's header). */
	std::string presetClass () const;
	/** The state as a .vstpreset's bytes; and a .vstpreset's bytes read into it (false: not one of its own). */
	bool savePreset (std::string& bytes);
	bool loadPreset (const std::string& bytes);

	/** The programs it shows a host (IUnitInfo's program lists), as JSON: each list's name and programs, and the
	 *  parameters that change the program. */
	std::string programsJson ();

	/** The plugin's window; null when it has none. */
	Steinberg::IPlugView* createView ();

	// IComponentHandler: what the window turns, handed to the processor in the next block.
	Steinberg::tresult PLUGIN_API beginEdit (Steinberg::Vst::ParamID) override { return Steinberg::kResultOk; }
	Steinberg::tresult PLUGIN_API performEdit (Steinberg::Vst::ParamID id, Steinberg::Vst::ParamValue value) override;
	Steinberg::tresult PLUGIN_API endEdit (Steinberg::Vst::ParamID) override { return Steinberg::kResultOk; }
	Steinberg::tresult PLUGIN_API restartComponent (Steinberg::int32) override { return Steinberg::kResultOk; }
	Steinberg::tresult PLUGIN_API queryInterface (const Steinberg::TUID iid, void** obj) override;
	Steinberg::uint32 PLUGIN_API addRef () override { return 1000; }
	Steinberg::uint32 PLUGIN_API release () override { return 1000; }

private:
	Plug () = default;

	VST3::Hosting::Module::Ptr module;
	Steinberg::IPtr<Steinberg::Vst::PlugProvider> provider;
	Steinberg::IPtr<Steinberg::Vst::IComponent> component;
	Steinberg::IPtr<Steinberg::Vst::IAudioProcessor> processor;
	Steinberg::IPtr<Steinberg::Vst::IEditController> edit;
	Steinberg::Vst::HostProcessData data;
	Steinberg::Vst::ProcessContext context {};
	// (the SDK's own 50 a block: a busy block's last events — a note's end among them — were dropped, the note held for ever;
	// Lily#'s request 9, 2026-12-02)
	Steinberg::Vst::EventList inEvents {1024}, outEvents {1024};
	Steinberg::Vst::ParameterChanges inParams {64};
	Steinberg::Vst::ParameterChangeTransfer fromWindow {4096};
	std::vector<Steinberg::Vst::ParamID> ccParam;   // by channel × controller number (kNoParamId: none)
	std::string modulePath, className, vendorName;
	VST3::UID classId;
	bool active = false;
};

} // namespace suonatore::host
