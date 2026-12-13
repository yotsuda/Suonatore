# Suonatore's VST3 plugin (docs/DESIGN.md). The SDK first: tools/get-vst3sdk.ps1.
#   cmake -S plugin -B plugin/build -G "Visual Studio 18 2026" -A x64
#   cmake --build plugin/build --config Release
#   ctest --test-dir plugin/build -C Release
cmake_minimum_required(VERSION 3.25)

option(SMTG_ENABLE_VST3_PLUGIN_EXAMPLES "Enable VST 3 Plug-in Examples" OFF)
option(SMTG_ENABLE_VST3_HOSTING_EXAMPLES "Enable VST 3 Hosting Examples" OFF)
option(SMTG_ENABLE_VSTGUI_SUPPORT "Enable VSTGUI Support" OFF)
# The bundle is copied where the DAW looks by tools/install.ps1, not linked (a link needs the administrator).
set(SMTG_CREATE_PLUGIN_LINK OFF CACHE BOOL "" FORCE)

set(vst3sdk_SOURCE_DIR "${CMAKE_CURRENT_SOURCE_DIR}/external/vst3sdk")
if(NOT EXISTS "${vst3sdk_SOURCE_DIR}/CMakeLists.txt")
    message(FATAL_ERROR "No VST3 SDK in ${vst3sdk_SOURCE_DIR}: run plugin/tools/get-vst3sdk.ps1")
endif()

project(Suonatore VERSION 0.0.1 LANGUAGES CXX)
set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
if(MSVC)
    # The sources are UTF-8 (the Japanese system's code page would misread them), and u8path is how a
    # UTF-8 path becomes a path without char8_t everywhere.
    add_compile_options(/utf-8)
    add_compile_definitions(_SILENCE_CXX20_U8PATH_DEPRECATION_WARNING)
endif()

add_subdirectory(${vst3sdk_SOURCE_DIR} ${PROJECT_BINARY_DIR}/vst3sdk)
smtg_enable_vst3_sdk()

# What the tests reach without the SDK.
add_library(suonatore-core STATIC source/json.cpp source/player.cpp source/link.cpp source/sound.cpp source/audio.cpp source/capture.cpp)
target_include_directories(suonatore-core PUBLIC source)

smtg_add_vst3plugin(Suonatore
    source/entry.cpp
    source/plugin.cpp
    source/plugin.h
    source/capturePlugin.cpp
    source/capturePlugin.h
    source/version.h
    # The one-component base is not in the SDK's library.
    ${vst3sdk_SOURCE_DIR}/public.sdk/source/vst/vstsinglecomponenteffect.cpp
    ${vst3sdk_SOURCE_DIR}/public.sdk/source/vst/vstsinglecomponenteffect.h
)
target_link_libraries(Suonatore PRIVATE sdk suonatore-core)

# The host (docs/host-design.md): a small DAW for one .lys — Suonatore and an instrument per part, to the sound card.
if(WIN32)
    add_executable(suonatore-host
        host/main.cpp
        host/plug.cpp
        host/plug.h
        host/engine.cpp
        host/engine.h
        host/measure.cpp
        host/measure.h
        host/pitch.h
        host/transport.h
        host/wasapi.cpp
        host/wasapi.h
        ${vst3sdk_SOURCE_DIR}/public.sdk/source/vst/hosting/plugprovider.cpp
        ${vst3sdk_SOURCE_DIR}/public.sdk/source/vst/hosting/module_win32.cpp
        ${vst3sdk_SOURCE_DIR}/public.sdk/source/common/memorystream.cpp
        ${vst3sdk_SOURCE_DIR}/public.sdk/source/vst/vstpresetfile.cpp
    )
    target_include_directories(suonatore-host PRIVATE host)
    target_link_libraries(suonatore-host PRIVATE sdk_hosting suonatore-core ole32 avrt shell32)
endif()

enable_testing()
add_executable(suonatore-tests test/tests.cpp)
target_include_directories(suonatore-tests PRIVATE host)
target_link_libraries(suonatore-tests PRIVATE suonatore-core)
add_test(NAME suonatore-tests COMMAND suonatore-tests)
