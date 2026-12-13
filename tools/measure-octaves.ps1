param(
    [string]$Instrument = 'HALion Sonic',   # the instrument whose library sounds are measured (its .vst3 found in the VST3 folders)
    [switch]$Again                            # measure every sound, not only those the table lacks
)
# The octaves table the extension carries (extension/octaves.json, src/octaves.ts): each library sound of the instrument kept
# on this PC (Documents\VST3 Presets) struck unheard by the host built here, and the octave it is off measured. Hours for
# HALion Sonic's ~1,400 sounds; stopped, it goes on where it was. Needs the host built (pack-extension.ps1 or a cmake build).
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$host_ = Join-Path $root 'plugin/build/bin/Release/suonatore-host.exe'
if (-not (Test-Path $host_)) { throw "no host built: $host_ (tools/pack-extension.ps1 builds it)" }
# (run from a copy: the build may write the host meanwhile)
$copy = Join-Path ([IO.Path]::GetTempPath()) 'suonatore-host-measure.exe'
Copy-Item $host_ $copy -Force
$host_ = $copy
$vst3 = @("$env:CommonProgramFiles\VST3", "$env:LOCALAPPDATA\Programs\Common\VST3") |
    Where-Object { Test-Path $_ } |
    ForEach-Object { Get-ChildItem $_ -Recurse -Directory -Filter "$Instrument.vst3" -ErrorAction SilentlyContinue } |
    Select-Object -First 1 -ExpandProperty FullName
if (-not $vst3) { throw "no $Instrument.vst3 in the VST3 folders" }
$a = @('--no-warnings', (Join-Path $root 'extension/tools/measure-octaves.ts'), '--host', $host_, '--plugin', $vst3, '--name', $Instrument)
if ($Again) { $a += '--again' }
node @a
if ($LASTEXITCODE -ne 0) { throw 'the measuring failed' }
