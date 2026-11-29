# Platform-independent DSP + IPC logic. Used by the APO (consumer side) and
# the app (producer side), and fully unit-testable without audiodg.exe.
#
# The voice chain (noise suppression) uses RNNoise; only binaries that use
# the chain (the APO, the tests) pull it in at link time.
include(${PROJECT_SOURCE_DIR}/cmake/Rnnoise.cmake)

add_library(somike_dsp STATIC
    src/canonical_convert.cpp
    src/capture_effect.cpp
    src/dynamics.cpp
    src/injector.cpp
    src/linear_resampler.cpp
    src/mixer.cpp
    src/noise_suppressor.cpp
    src/rational_resampler.cpp
    src/ring_reader.cpp
    src/ring_writer.cpp
    src/voice_chain.cpp
    src/voice_mixer.cpp
    src/voice_settings.cpp
)
add_library(somike::dsp ALIAS somike_dsp)

target_include_directories(somike_dsp PUBLIC ${CMAKE_CURRENT_SOURCE_DIR}/include)
target_link_libraries(somike_dsp PUBLIC somike::protocol PRIVATE somike::rnnoise)
somike_configure_target(somike_dsp)
