// REAPER made ready for a score in one go (Lily# docs/daw-link-design.md §8): a ReaScript (Lua) that gives
// each part a track named after it with Suonatore on it — told the .lys, the score and the part through
// the plugin's state ("vst_chunk"), and sounding the part itself through Lily#'s sound font, or an
// instrument of the user's after it (then Suonatore's Sound is off) — mutes the parts the score does not sound,
// and writes the tempo map and the section markers. Run again, it keeps the tracks it made (and the
// instrument and mute the user chose) and adds what is new. One undo step.

import { VOICE_SUFFIX } from './hub.ts';
import type { LinkSong } from './lily.ts';

export interface ReaperSetup {
    /** The .lys as the plugin's state names it. */
    path: string;
    score: string | null;
    song: LinkSong;
    /** The instrument put after Suonatore on a new track, as REAPER names it in its FX list. */
    instrument: string;
    title: string;
    /** The tempo map and the markers alone: no track made or touched (the score's tempo changed: autoTempo.ts). */
    tempoOnly?: boolean;
}

export const SUONATORE_FX = 'VST3i: Suonatore (Yoshifumi Tsuda)';
/** Suonatore Capture (plugin/source/capture.h): on the master, for Lily#'s MP4 with REAPER's sound. */
export const CAPTURE_FX = 'VST3: Suonatore Capture (Yoshifumi Tsuda)';
/** None: Suonatore plays the part itself, through Lily#'s sound font (owner's decision 2026-11-29). */
export const DEFAULT_INSTRUMENT = '';
/** What earlier set-ups put after Suonatore: taken off again (it was this script's, not the user's). */
export const OLD_DEFAULT_INSTRUMENT = 'VSTi: ReaSynth (Cockos)';
/** Where the markers the script made are remembered, so that a second run takes back only its own. */
export const EXT_SECTION = 'Suonatore';

/** A Lua string literal of `s` (long strings would choke on "]]"; this escapes instead). */
export function lua(s: string): string {
    return '"' + [...Buffer.from(s, 'utf8')].map(b => {
        if (b === 0x22) { return '\\"'; }
        if (b === 0x5c) { return '\\\\'; }
        if (b < 0x20 || b >= 0x7f) { return '\\' + String(b).padStart(3, '0'); }
        return String.fromCharCode(b);
    }).join('') + '"';
}

/** The plugin's state for a track (Suonatore plugin.cpp getState/setState), as JSON. */
export function stateJson(path: string, score: string | null, part: string): string {
    return JSON.stringify({ suonatore: 1, path, score: score ?? '', part, snapshot: null });
}

const num = (n: number) => Number.isInteger(n) ? String(n) : String(Math.round(n * 1e9) / 1e9);

export function reaperSetupScript(o: ReaperSetup): string {
    const s = o.song;
    // Tempo and meter rows by place: { q, bpm, num, den } — 0 for no change of meter.
    const rows = new Map<number, { bpm?: number; num?: number; den?: number }>();
    for (const t of s.Tempo) { rows.set(t.Q, { ...rows.get(t.Q), bpm: t.Bpm }); }
    for (const m of s.Meters) { rows.set(m.Q, { ...rows.get(m.Q), num: m.Num, den: m.Den }); }
    const tempo = [...rows.entries()].sort((a, b) => a[0] - b[0]);
    // Each part's track; a sung part's voice on a track of its own after it (`NAME (voice)`), and the part's
    // instrument muted, as the preview has a voice stand in for its instrument (owner's request 2026-11-29).
    const parts = o.tempoOnly ? [] : s.Parts.flatMap(p => [
        `  { name = ${lua(p.Name)}, muted = ${p.Muted || p.Sung}, voice = false, state = ${lua(stateJson(o.path, o.score, p.Name))} },`,
        ...(p.Sung ? [`  { name = ${lua(p.Name + VOICE_SUFFIX)}, muted = ${p.Muted}, voice = true, state = ${lua(stateJson(o.path, o.score, p.Name + VOICE_SUFFIX))} },`] : []),
    ]);
    return `-- Suonatore: REAPER made ready for ${o.title} (written by the Suonatore extension; run it again after
-- the score changes its parts or its tempo). One undo step.
local proj = 0
local parts = {
${parts.join('\n')}
}
local tempo = {   -- { quarter, bpm (0: as it was), beats (0: no change), unit }
${tempo.map(([q, r]) => `  { ${num(q)}, ${num(r.bpm ?? 0)}, ${r.num ?? 0}, ${r.den ?? 0} },`).join('\n')}
}
local markers = {
${s.Markers.map(m => `  { ${num(m.Q)}, ${lua(m.Name)} },`).join('\n')}
}
local SUONATORE = ${lua(SUONATORE_FX)}
local CAPTURE = ${lua(CAPTURE_FX)}
local INSTRUMENT = ${lua(o.instrument)}
local OLD_INSTRUMENT = ${lua(OLD_DEFAULT_INSTRUMENT)}

local b64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
local function base64(data)
  return ((data:gsub(".", function(x)
    local r, b = "", x:byte()
    for i = 8, 1, -1 do r = r .. (b % 2 ^ i - b % 2 ^ (i - 1) > 0 and "1" or "0") end
    return r
  end) .. "0000"):gsub("%d%d%d?%d?%d?%d?", function(x)
    if #x < 6 then return "" end
    local c = 0
    for i = 1, 6 do c = c + (x:sub(i, i) == "1" and 2 ^ (6 - i) or 0) end
    return b64:sub(c + 1, c + 1)
  end) .. ({ "", "==", "=" })[#data % 3 + 1])
end
-- A VST3's state as REAPER's vst_chunk holds it: the component's (its size, then 1, then the bytes) and
-- the controller's (none).
local function chunkOf(state)
  return base64(string.pack("<i4i4", #state, 1) .. state .. string.pack("<i4i4", 0, 0))
end

local function findFx(track, name)
  for i = 0, reaper.TrackFX_GetCount(track) - 1 do
    local _, n = reaper.TrackFX_GetFXName(track, i, "")
    if n == name or n:find(name, 1, true) == 1 then return i end
  end
  return -1
end

reaper.Undo_BeginBlock()
reaper.PreventUIRefresh(1)
local made, kept, missing = 0, 0, {}
for _, p in ipairs(parts) do
  local track
  for i = 0, reaper.CountTracks(proj) - 1 do
    local t = reaper.GetTrack(proj, i)
    local _, name = reaper.GetSetMediaTrackInfo_String(t, "P_NAME", "", false)
    if name == p.name and findFx(t, "VST3i: Suonatore") >= 0 then track = t break end
  end
  local fx
  if track then
    kept = kept + 1
    -- What an earlier set-up put after Suonatore (ReaSynth) goes: Suonatore sounds itself now.
    for i = reaper.TrackFX_GetCount(track) - 1, 0, -1 do
      local _, n = reaper.TrackFX_GetFXName(track, i, "")
      if n == OLD_INSTRUMENT and INSTRUMENT ~= OLD_INSTRUMENT then reaper.TrackFX_Delete(track, i) end
    end
    fx = findFx(track, "VST3i: Suonatore")
  else
    reaper.InsertTrackAtIndex(reaper.CountTracks(proj), true)
    track = reaper.GetTrack(proj, reaper.CountTracks(proj) - 1)
    reaper.GetSetMediaTrackInfo_String(track, "P_NAME", p.name, true)
    fx = reaper.TrackFX_AddByName(track, SUONATORE, false, -1)
    if fx < 0 then missing[#missing + 1] = "Suonatore" end
    if INSTRUMENT ~= "" and not p.voice and reaper.TrackFX_AddByName(track, INSTRUMENT, false, -1) < 0 then missing[#missing + 1] = INSTRUMENT end
    -- As the score has it: a part the score does not sound starts muted.
    reaper.SetMediaTrackInfo_Value(track, "B_MUTE", p.muted and 1 or 0)
    made = made + 1
  end
  if fx >= 0 then
    reaper.TrackFX_SetNamedConfigParm(track, fx, "vst_chunk", chunkOf(p.state))
    -- An instrument after Suonatore (the user's, or the setting's): it plays the part, Suonatore's own sound is off.
    local after = false
    for i = fx + 1, reaper.TrackFX_GetCount(track) - 1 do
      local _, n = reaper.TrackFX_GetFXName(track, i, "")
      if n:match("^%a+i: ") then after = true end
    end
    reaper.TrackFX_SetParam(track, fx, 0, after and 0 or 1)
  end
end
-- Suonatore Capture on the master, once (Export → MP4 with REAPER's sound; it passes the sound through untouched).
local master = reaper.GetMasterTrack(proj)
if findFx(master, "VST3: Suonatore Capture") < 0 and reaper.TrackFX_AddByName(master, CAPTURE, false, -1) < 0 then missing[#missing + 1] = "Suonatore Capture" end

-- The tempo map: every tempo and meter marker replaced by the score's, each placed by its quarter on the
-- map as it stands so far.
for i = reaper.CountTempoTimeSigMarkers(proj) - 1, 0, -1 do reaper.DeleteTempoTimeSigMarker(proj, i) end
for _, t in ipairs(tempo) do
  local at = reaper.TimeMap_QNToTime_abs(proj, t[1])
  local bpm = t[2] > 0 and t[2] or reaper.TimeMap_GetDividedBpmAtTime(at)
  reaper.SetTempoTimeSigMarker(proj, -1, at, -1, -1, bpm, t[3], t[4], false)
end
-- The section markers: this script's last ones taken back (by number and name), the score's put in.
local _, before = reaper.GetProjExtState(proj, ${lua(EXT_SECTION)}, "markers")
for line in before:gmatch("[^\\n]+") do
  local n, name = line:match("^(%d+)\\t(.*)$")
  if n then
    local i = 0
    while true do
      local ok, isrgn, _, _, nm, idx = reaper.EnumProjectMarkers3(proj, i)
      if ok == 0 then break end
      if not isrgn and idx == tonumber(n) and nm == name then reaper.DeleteProjectMarker(proj, idx, false) break end
      i = i + 1
    end
  end
end
local placed = {}
for _, m in ipairs(markers) do
  local at = reaper.TimeMap_QNToTime_abs(proj, m[1])
  reaper.AddProjectMarker2(proj, false, at, 0, m[2], -1, 0)
  placed[#placed + 1] = { at, m[2] }
end
-- Their numbers, found again by place and name (what AddProjectMarker2 returns is not the number).
local mine, i = {}, 0
while true do
  local ok, isrgn, pos, _, nm, idx = reaper.EnumProjectMarkers3(proj, i)
  if ok == 0 then break end
  if not isrgn then
    for k, p in ipairs(placed) do
      if p and math.abs(p[1] - pos) < 1e-6 and p[2] == nm then mine[#mine + 1] = idx .. "\\t" .. nm; placed[k] = false break end
    end
  end
  i = i + 1
end
reaper.SetProjExtState(proj, ${lua(EXT_SECTION)}, "markers", table.concat(mine, "\\n"))
reaper.PreventUIRefresh(-1)
reaper.UpdateArrange()
reaper.UpdateTimeline()
reaper.Undo_EndBlock(${lua(o.tempoOnly ? `Suonatore: the tempo map of ${o.title}` : `Suonatore: ready for ${o.title}`)}, -1)
local msg = string.format(${lua(o.tempoOnly ? 'Suonatore: the score\'s tempo changed - the tempo map of %s is written again (the tracks untouched: %d new, %d kept), %d tempo / meter marker(s), %d section marker(s). Undo takes it back.\n' : 'Suonatore: REAPER is ready for %s - %d new track(s), %d kept, %d tempo / meter marker(s), %d section marker(s). Undo takes it back.\n')},
  ${lua(o.title)}, made, kept, #tempo, #markers)
if #missing > 0 then msg = msg .. "Not found in REAPER's FX list: " .. table.concat(missing, ", ") .. "\\n" end
reaper.ShowConsoleMsg(msg)
`;
}
