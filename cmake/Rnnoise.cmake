# RNNoise 0.2 (Xiph.Org, BSD-3-Clause): the noise suppressor of the voice
# chain. Built here as a static C library (the project has no CMake build of
# its own). The release tarball already contains the trained model
# (src/rnnoise_data.c), so nothing is downloaded at build time besides it.
#
#   target: somike::rnnoise   (include <rnnoise.h>)
#
# SIMD: SSE2 is the x64 baseline; the SSE4.1 and AVX2 kernels are compiled
# separately and chosen at run time (RNN_ENABLE_X86_RTCD), so the APO runs on
# every x64 CPU and uses AVX2 where it exists.
include_guard(GLOBAL)
include(FetchContent)

# Pinned release tarball + hash: reproducible and tamper-evident.
FetchContent_Declare(rnnoise
    URL https://github.com/xiph/rnnoise/releases/download/v0.2/rnnoise-0.2.tar.gz
    URL_HASH SHA256=90FCE4B00B9FF24C08DBFE31B82FFD43BAE383D85C5535676D28B0A2B11C0D37
    DOWNLOAD_EXTRACT_TIMESTAMP TRUE
)
FetchContent_MakeAvailable(rnnoise)  # only unpacks it: there is no CMakeLists.txt inside

set(_rnn ${rnnoise_SOURCE_DIR}/src)
add_library(somike_rnnoise STATIC
    ${_rnn}/celt_lpc.c
    ${_rnn}/denoise.c
    ${_rnn}/kiss_fft.c
    ${_rnn}/nnet.c
    ${_rnn}/nnet_default.c
    ${_rnn}/parse_lpcnet_weights.c
    ${_rnn}/pitch.c
    ${_rnn}/rnn.c
    ${_rnn}/rnnoise_data.c
    ${_rnn}/rnnoise_tables.c
    ${_rnn}/x86/x86_dnn_map.c
    ${_rnn}/x86/x86cpu.c
    ${_rnn}/x86/nnet_sse4_1.c
    ${_rnn}/x86/nnet_avx2.c
)
add_library(somike::rnnoise ALIAS somike_rnnoise)

target_include_directories(somike_rnnoise
    SYSTEM PUBLIC ${rnnoise_SOURCE_DIR}/include
    PRIVATE ${_rnn}
)
set_target_properties(somike_rnnoise PROPERTIES C_STANDARD 11 C_STANDARD_REQUIRED ON)
# GCC and Clang define __SSE__/__SSE2__ on x64, which is what selects the SIMD
# code in vec.h; MSVC does not, so they are set here. (The upstream switch
# OPUS_X86_MAY_HAVE_SSE2 would also include opus_defines.h, which RNNoise does
# not ship.)
target_compile_definitions(somike_rnnoise PRIVATE
    RNNOISE_BUILD
    RNN_ENABLE_X86_RTCD
    __SSE__
    __SSE2__
    _USE_MATH_DEFINES
    _CRT_SECURE_NO_WARNINGS
)
set_source_files_properties(${_rnn}/x86/nnet_sse4_1.c PROPERTIES
    COMPILE_DEFINITIONS OPUS_X86_MAY_HAVE_SSE4_1)
set_source_files_properties(${_rnn}/x86/nnet_avx2.c PROPERTIES
    COMPILE_DEFINITIONS OPUS_X86_MAY_HAVE_SSE4_1
    COMPILE_OPTIONS /arch:AVX2)

if(MSVC)
    # Third-party code: no first-party warning level, but the same hardening
    # as everything else that is loaded into audiodg.exe.
    target_compile_options(somike_rnnoise PRIVATE /W1 /utf-8 /guard:cf /fp:precise)
endif()

unset(_rnn)
