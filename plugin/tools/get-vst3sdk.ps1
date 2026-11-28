# Fetches the VST3 SDK (MIT since 3.8) into plugin/external/vst3sdk, at the tag the plugin is built
# against, with the submodules it needs (base, pluginterfaces, public.sdk, cmake; vstgui is not used).
param([string]$Tag = 'v3.8.1_build_84')
$ErrorActionPreference = 'Stop'
$dest = Join-Path $PSScriptRoot '..\external\vst3sdk'
if (Test-Path (Join-Path $dest '.git')) {
    $have = git -C $dest describe --tags 2>$null
    if ($have -eq $Tag) { "vst3sdk $Tag is there"; return }
    throw "plugin/external/vst3sdk is at $have, not $Tag - remove it and run again"
}
git clone --quiet --depth 1 --branch $Tag https://github.com/steinbergmedia/vst3sdk $dest
foreach ($m in 'base', 'pluginterfaces', 'public.sdk', 'cmake', 'doc') {
    if ($m -eq 'doc') { continue }
    git -C $dest submodule update --init --depth 1 $m
}
"vst3sdk $Tag fetched into $dest"
