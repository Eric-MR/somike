// Flush-to-zero / denormals-are-zero for the scope of a processing call.
//
// Recursive filters and fading gains decay towards zero and pass through
// denormal numbers, which are up to 100x slower on x86. The audio engine does
// not guarantee the MXCSR mode of its real-time threads, so the APO sets it
// around its own processing and restores it afterwards (like JUCE's
// ScopedNoDenormals).
#pragma once

#if defined(_M_X64) || defined(__x86_64__) || defined(_M_IX86) || defined(__i386__)
#include <xmmintrin.h>
#define SOMIKE_HAS_MXCSR 1
#endif

namespace somike::dsp::detail {

class ScopedFlushDenormals {
public:
#if defined(SOMIKE_HAS_MXCSR)
    ScopedFlushDenormals() noexcept : saved_(_mm_getcsr()) {
        _mm_setcsr(saved_ | kFlushToZero | kDenormalsAreZero);
    }
    ~ScopedFlushDenormals() { _mm_setcsr(saved_); }
#else
    ScopedFlushDenormals() noexcept = default;
#endif
    ScopedFlushDenormals(const ScopedFlushDenormals&) = delete;
    ScopedFlushDenormals& operator=(const ScopedFlushDenormals&) = delete;

private:
#if defined(SOMIKE_HAS_MXCSR)
    static constexpr unsigned kFlushToZero = 0x8000;
    static constexpr unsigned kDenormalsAreZero = 0x0040;
    unsigned saved_;
#endif
};

}  // namespace somike::dsp::detail
