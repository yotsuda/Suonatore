param(
    [string]$Out = "$PSScriptRoot/../out/extension",   # the staging folder and the .vsix
    [string]$Config = 'Release',
    [switch]$Sign   # the host and the plugin's DLL signed before they are packed (tools/sign.ps1: az login first)
)
# Suonatore as a VS Code extension (docs/DESIGN.md §1): the extension (extension/, its tests, bundled by
# esbuild) with the VST3 plugin (plugin/, built with CMake, its tests and the SDK's validator) inside it at
# plugin/Suonatore.vst3 — the extension puts it in the user's VST3 folder when it starts (src/plugin.ts).
# `vsce package --target win32-x64`. Packages only: it publishes nothing. Windows for now.
$ErrorActionPreference = 'Stop'
if (-not ($IsWindows -or $env:OS -eq 'Windows_NT')) { throw 'packed on Windows for now (the plugin is built for win32-x64)' }
$root = (Resolve-Path "$PSScriptRoot/..").Path
$ext = Join-Path $root 'extension'
$plugin = Join-Path $root 'plugin'
# (a command run with no input: through cmd < NUL, which keeps a console's input from reaching it)
function Run([string]$file, [string[]]$arguments) {
    $line = ($arguments | ForEach-Object { if ($_ -match '[\s"]') { '"' + $_.Replace('"', '\"') + '"' } else { $_ } }) -join ' '
    # (quoted only when it must be: cmd does not find npm.cmd as "npm")
    $command = if ($file -match '\s') { "`"$file`"" } else { $file }
    cmd /d /s /c "$command $line < NUL"
}

# 1. The plugin: the SDK, CMake (Visual Studio's own when none is on the PATH), its tests.
& (Join-Path $plugin 'tools/get-vst3sdk.ps1') | Out-Null
$cmake = (Get-Command cmake -ErrorAction SilentlyContinue).Source
if (-not $cmake) {
    $vswhere = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
    $vs = if (Test-Path $vswhere) { & $vswhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath } else { $null }
    if ($vs) { $cmake = Join-Path $vs 'Common7\IDE\CommonExtensions\Microsoft\CMake\CMake\bin\cmake.exe' }
}
if (-not $cmake -or -not (Test-Path $cmake)) { throw 'no CMake: install Visual Studio with C++ (it carries CMake), or put cmake on the PATH' }
$build = Join-Path $plugin 'build'
if (-not (Test-Path (Join-Path $build 'CMakeCache.txt'))) {
    Run $cmake @('-S', $plugin, '-B', $build, '-A', 'x64')
    if ($LASTEXITCODE -ne 0) { throw 'cmake configure failed' }
}
# (the build runs the SDK's validator on the plugin: a plugin it fails fails the build)
Run $cmake @('--build', $build, '--config', $Config, '--target', 'Suonatore', 'suonatore-tests', 'suonatore-host')
if ($LASTEXITCODE -ne 0) { throw 'the plugin did not build' }
& (Join-Path $build "bin/$Config/suonatore-tests.exe")
if ($LASTEXITCODE -ne 0) { throw 'the plugin''s tests failed' }
$bundle = Join-Path $build "VST3/$Config/Suonatore.vst3"

# 2. The extension: its packages, its tests, its type check, its bundle.
Push-Location $ext
try {
    Run npm @('ci', '--no-audit', '--no-fund')
    if ($LASTEXITCODE -ne 0) { throw 'npm ci failed' }
    Run npm @('test')
    if ($LASTEXITCODE -ne 0) { throw 'the extension''s tests failed' }
    Run npx @('tsc', '--noEmit')
    if ($LASTEXITCODE -ne 0) { throw 'the extension does not type-check' }
    Run npm @('run', 'build')
    if ($LASTEXITCODE -ne 0) { throw 'the extension did not build' }
} finally { Pop-Location }

# 3. The package: only what runs, the icon, the notices and the plugin.
if (Test-Path $Out) { Remove-Item -Recurse -Force $Out }
$stage = Join-Path $Out 'stage'
New-Item -ItemType Directory -Force $stage | Out-Null
$Out = (Resolve-Path $Out).Path
Copy-Item (Join-Path $ext 'package.json'), (Join-Path $ext 'icon.png') $stage
Copy-Item (Join-Path $ext 'dist') (Join-Path $stage 'dist') -Recurse
Get-ChildItem (Join-Path $stage 'dist') -Filter *.map | Remove-Item
Copy-Item (Join-Path $root 'README.md'), (Join-Path $root 'CHANGELOG.md'), (Join-Path $root 'LICENSE'), (Join-Path $root 'THIRD-PARTY-NOTICES.md') $stage
New-Item -ItemType Directory -Force (Join-Path $stage 'plugin') | Out-Null
Copy-Item $bundle (Join-Path $stage 'plugin/Suonatore.vst3') -Recurse
# The host (docs/host-design.md): the instruments played without a DAW.
Copy-Item (Join-Path $build "bin/$Config/suonatore-host.exe") (Join-Path $stage 'plugin/suonatore-host.exe')
Get-ChildItem (Join-Path $stage 'plugin') -Recurse -Include *.pdb, *.lib, *.exp, *.ilk | Remove-Item
# The SDK's license (MIT) goes with the plugin built from it.
Copy-Item (Join-Path $plugin 'external/vst3sdk/LICENSE.txt') (Join-Path $stage 'plugin/VST3-SDK-LICENSE.txt')
[IO.File]::WriteAllText((Join-Path $stage '.vscodeignore'), "")
if ($Sign) { & (Join-Path $PSScriptRoot 'sign.ps1') (Get-ChildItem (Join-Path $stage 'plugin') -Recurse -File -Include *.exe, *.vst3).FullName }

$version = (Get-Content (Join-Path $stage 'package.json') -Raw | ConvertFrom-Json).version
Push-Location $stage
try {
    Run npx @('--yes', '@vscode/vsce@4.1.1', 'package', '--target', 'win32-x64', '--no-dependencies', '--out', $Out)
    if ($LASTEXITCODE -ne 0) { throw 'vsce package failed' }
} finally { Pop-Location }
"Suonatore $version"
Get-ChildItem $Out -Filter *.vsix | ForEach-Object { "{0} {1:F1} MB" -f $_.Name, ($_.Length / 1MB) }
