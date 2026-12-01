param(
    [string]$Code,          # the VS Code CLI (code.cmd); found on the PATH or in the user install when not given
    [switch]$NoPack,        # install the .vsix already in out/extension instead of packing it again
    [string]$Out = "$PSScriptRoot\..\out\extension"
)
# Packs Suonatore (pack-extension.ps1) and installs it into this PC's VS Code, over any earlier one; the
# plugin goes into the user's VST3 folder too (the extension does that when it starts; this does it now,
# so a DAW finds it before VS Code is reloaded). Never publishes.
$ErrorActionPreference = 'Stop'

if (-not $NoPack) {
    & "$PSScriptRoot\pack-extension.ps1" -Out $Out
}
$vsix = Get-ChildItem $Out -Filter *.vsix -ErrorAction SilentlyContinue | Sort-Object LastWriteTime | Select-Object -Last 1
if (-not $vsix) { throw "no .vsix in ${Out}: run without -NoPack" }

if (-not $Code) {
    $Code = (Get-Command code.cmd -ErrorAction SilentlyContinue).Source
    if (-not $Code) { $Code = "$env:LOCALAPPDATA\Programs\Microsoft VS Code\bin\code.cmd" }
}
if (-not (Test-Path $Code)) { throw "no VS Code CLI at ${Code}: pass -Code <path to code.cmd>" }

"installing {0} into {1}" -f $vsix.Name, $Code
cmd /d /s /c "`"$Code`" --install-extension `"$($vsix.FullName)`" --force < NUL"
if ($LASTEXITCODE -ne 0) { throw "code --install-extension failed" }
cmd /d /s /c "`"$Code`" --list-extensions --show-versions < NUL" | Select-String '^yotsuda\.' | ForEach-Object { "  $_" }

# The plugin, now. A DAW that has it loaded holds the old file: then it waits for the DAW to close (the
# extension tries again each time it starts).
$carried = Join-Path $Out 'stage\plugin\Suonatore.vst3'
$folder = Join-Path $env:LOCALAPPDATA 'Programs\Common\VST3'
$target = Join-Path $folder 'Suonatore.vst3'
try {
    New-Item -ItemType Directory $folder -Force | Out-Null
    if (Test-Path "$target.new") { Remove-Item "$target.new" -Recurse -Force }
    Copy-Item $carried "$target.new" -Recurse
    if (Test-Path $target) { Remove-Item $target -Recurse -Force }
    Rename-Item "$target.new" (Split-Path $target -Leaf)
    "  the plugin: $target"
} catch {
    # Never left there: a DAW reads Suonatore.vst3.new as a bundle of its own and plays its build (the extension's
    # installPlugin learnt it on 2026-11-30; this script left one again on 2026-12-01).
    Remove-Item "$target.new" -Recurse -Force -ErrorAction SilentlyContinue
    "  the plugin was not replaced ($($_.Exception.Message)): close the DAW, then reload VS Code"
}

# The name under the extension's title (as Orecchiante's deploy-extension.ps1: the owner, 2026-11-20):
# VS Code shows the Marketplace's publisher name, and an extension not published there gets only "yotsuda".
$id = 'yotsuda.' + (Get-Content "$PSScriptRoot\..\extension\package.json" -Raw | ConvertFrom-Json).name
$record = "$HOME\.vscode\extensions\extensions.json"
if (Test-Path $record) {
    $entries = Get-Content $record -Raw | ConvertFrom-Json
    $entry = $entries | Where-Object { $_.identifier.id -eq $id } | Select-Object -Last 1
    if ($entry -and $entry.metadata) {
        $entry.metadata | Add-Member -NotePropertyName publisherDisplayName -NotePropertyValue 'Yoshifumi Tsuda' -Force
        [IO.File]::WriteAllText($record, (ConvertTo-Json -InputObject @($entries) -Depth 20 -Compress), [Text.UTF8Encoding]::new($false))
        "  $id shown as by Yoshifumi Tsuda"
    } else { "  (no entry for $id in ${record}: its publisher is shown as yotsuda)" }
}
"done: reload the VS Code windows (Developer: Reload Window). Suonatore needs a Lily# that gives the song to a DAW (linkVersion 1, with follow)."
