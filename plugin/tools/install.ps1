# Copies the built plugin where a DAW looks for this user's VST3 plugins (no administrator needed):
# %LOCALAPPDATA%\Programs\Common\VST3 (the VST3 standard's per-user folder). A DAW that has it loaded
# keeps the old file locked: close the DAW first.
param([string]$Config = 'Release')
$ErrorActionPreference = 'Stop'
$built = Join-Path $PSScriptRoot "..\build\VST3\$Config\Suonatore.vst3"
if (-not (Test-Path $built)) { throw "not built: $built" }
$dest = Join-Path $env:LOCALAPPDATA 'Programs\Common\VST3'
New-Item -ItemType Directory $dest -Force | Out-Null
$target = Join-Path $dest 'Suonatore.vst3'
if (Test-Path $target) { Remove-Item $target -Recurse -Force }
Copy-Item $built $target -Recurse
"installed: $target"
