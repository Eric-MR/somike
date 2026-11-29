#include "somike/dsp/voice_settings.h"

#include <algorithm>
#include <atomic>
#include <cmath>

#include "somike/dsp/detail/atomic_field.h"
#include "somike/protocol/shared_ring.h"

namespace somike::dsp {

namespace proto = somike::protocol;
using namespace detail;

namespace {

float Finite(float value, float fallback) noexcept { return std::isfinite(value) ? value : fallback; }

// Within `window_ms` of now. Slightly in the future is fine (another thread's
// clock reading); far in the future means "from before a reboot".
bool Recent(std::uint64_t then_ms, std::uint64_t now_ms, std::uint64_t window_ms) noexcept {
    if (then_ms == 0) {
        return false;
    }
    return (then_ms <= now_ms ? now_ms - then_ms : then_ms - now_ms) <= window_ms;
}

bool Usable(std::span<const std::byte> region) noexcept {
    return region.size() >= proto::kRegionBytes &&
           reinterpret_cast<std::uintptr_t>(region.data()) % 64 == 0 &&
           proto::HeaderIsCompatible(*reinterpret_cast<const proto::RegionHeader*>(region.data()));
}

const proto::VoiceBlock& VoiceOf(const std::byte* base) noexcept {
    return reinterpret_cast<const proto::RegionHeader*>(base)->voice;
}

std::uint32_t FlagsOf(const VoiceParams& p) noexcept {
    std::uint32_t flags = 0;
    if (p.high_pass) flags |= proto::kVoiceHighPass;
    if (p.noise_suppression) flags |= proto::kVoiceNoiseSuppression;
    if (p.gate) flags |= proto::kVoiceGate;
    if (p.compressor) flags |= proto::kVoiceCompressor;
    if (p.limiter) flags |= proto::kVoiceLimiter;
    return flags;
}

// Copies the seqlock-protected fields; false when a write was in progress.
// Boehm's reader pattern: acquire load, relaxed data loads, acquire fence,
// relaxed re-check.
bool ReadConsistent(const proto::VoiceBlock& v, std::uint32_t& sequence, VoiceParams& out) noexcept {
    const std::uint32_t before = LoadAcquire(v.sequence);
    if ((before & 1u) != 0) {
        return false;
    }
    const std::uint32_t flags = LoadRelaxed(v.flags);
    const float gain = BitsToFloat(LoadRelaxed(v.gain_db_bits));
    const float suppression = BitsToFloat(LoadRelaxed(v.suppression_bits));
    const float threshold = BitsToFloat(LoadRelaxed(v.gate_threshold_db_bits));
    std::atomic_thread_fence(std::memory_order_acquire);
    if (LoadRelaxed(v.sequence) != before) {
        return false;
    }
    VoiceParams p;
    p.gain_db = gain;
    p.high_pass = (flags & proto::kVoiceHighPass) != 0;
    p.noise_suppression = (flags & proto::kVoiceNoiseSuppression) != 0;
    p.suppression = suppression;
    p.gate = (flags & proto::kVoiceGate) != 0;
    p.gate_threshold_db = threshold;
    p.compressor = (flags & proto::kVoiceCompressor) != 0;
    p.limiter = (flags & proto::kVoiceLimiter) != 0;
    out = SanitizeVoiceParams(p);
    sequence = before;
    return true;
}

}  // namespace

VoiceParams SanitizeVoiceParams(const VoiceParams& params) noexcept {
    const VoiceParams defaults;
    VoiceParams p = params;
    p.gain_db = std::clamp(Finite(p.gain_db, defaults.gain_db), kVoiceMinGainDb, kVoiceMaxGainDb);
    p.suppression = std::clamp(Finite(p.suppression, defaults.suppression), 0.0f, 1.0f);
    p.gate_threshold_db = std::clamp(Finite(p.gate_threshold_db, defaults.gate_threshold_db),
                                     kVoiceMinGateDb, kVoiceMaxGateDb);
    return p;
}

bool IsBypass(const VoiceParams& params) noexcept {
    return std::abs(params.gain_db) < 0.005f && !params.high_pass && !params.noise_suppression &&
           !params.gate && !params.compressor && !params.limiter;
}

// ---------------------------------------------------------------------------
// app side
// ---------------------------------------------------------------------------
void PublishVoiceParams(std::span<std::byte> region, const VoiceParams& params) noexcept {
    if (!Usable(region)) {
        return;
    }
    proto::VoiceBlock& v = proto::HeaderOf(region.data())->voice;
    const VoiceParams p = SanitizeVoiceParams(params);

    // Single writer (the app). An odd value left by a writer that died
    // mid-update is rounded up, so readers never wait forever.
    std::uint32_t sequence = LoadRelaxed(v.sequence);
    sequence += (sequence & 1u);
    StoreRelaxed(v.sequence, sequence + 1u);
    std::atomic_thread_fence(std::memory_order_release);
    StoreRelaxed(v.flags, FlagsOf(p));
    StoreRelaxed(v.gain_db_bits, FloatToBits(p.gain_db));
    StoreRelaxed(v.suppression_bits, FloatToBits(p.suppression));
    StoreRelaxed(v.gate_threshold_db_bits, FloatToBits(p.gate_threshold_db));
    StoreRelease(v.sequence, sequence + 2u);
    StoreRelease(v.magic, proto::kVoiceMagic);
}

bool ReadPublishedVoiceParams(std::span<const std::byte> region, VoiceParams& out) noexcept {
    if (!Usable(region)) {
        return false;
    }
    const proto::VoiceBlock& v = VoiceOf(region.data());
    if (LoadAcquire(v.magic) != proto::kVoiceMagic) {
        return false;
    }
    std::uint32_t sequence = 0;
    return ReadConsistent(v, sequence, out);
}

void RequestVoiceMeter(std::span<std::byte> region, std::uint64_t now_ms) noexcept {
    if (!Usable(region)) {
        return;
    }
    StoreRelease(proto::HeaderOf(region.data())->voice.meter_request_ms, now_ms);
}

VoiceMeterSnapshot ReadVoiceMeter(std::span<const std::byte> region) noexcept {
    VoiceMeterSnapshot snapshot;
    if (!Usable(region)) {
        return snapshot;
    }
    const proto::VoiceMeterBlock& m =
        reinterpret_cast<const proto::RegionHeader*>(region.data())->voice_meter;
    snapshot.heartbeat_ms = LoadAcquire(m.heartbeat_ms);
    VoiceMeter& out = snapshot.meter;
    const VoiceMeter defaults;
    out.level_db = std::clamp(Finite(BitsToFloat(LoadRelaxed(m.level_db_bits)), defaults.level_db),
                              -100.0f, 40.0f);
    out.output_db = std::clamp(Finite(BitsToFloat(LoadRelaxed(m.output_db_bits)), defaults.output_db),
                               -100.0f, 40.0f);
    out.reduction_db = std::clamp(Finite(BitsToFloat(LoadRelaxed(m.reduction_db_bits)), 0.0f), 0.0f, 100.0f);
    out.speech = std::clamp(Finite(BitsToFloat(LoadRelaxed(m.speech_bits)), -1.0f), -1.0f, 1.0f);
    out.gate_open = LoadRelaxed(m.gate_open) != 0;
    out.active_flags = LoadRelaxed(m.active_flags) & proto::kVoiceKnownFlags;
    out.sample_rate = LoadRelaxed(m.sample_rate);
    out.channels = LoadRelaxed(m.channels);
    return snapshot;
}

bool IsVoiceMeterFresh(const VoiceMeterSnapshot& snapshot, std::uint64_t now_ms,
                       std::uint64_t window_ms) noexcept {
    return Recent(snapshot.heartbeat_ms, now_ms, window_ms);
}

// ---------------------------------------------------------------------------
// APO side
// ---------------------------------------------------------------------------
void VoiceSettingsReader::Attach(std::span<std::byte> region, bool writable) noexcept {
    const bool ok = region.size() >= proto::kRegionBytes &&
                    reinterpret_cast<std::uintptr_t>(region.data()) % 64 == 0;
    base_ = ok ? region.data() : nullptr;
    writable_ = ok && writable;
    polled_ = false;
}

void VoiceSettingsReader::Detach() noexcept {
    base_ = nullptr;
    writable_ = false;
    polled_ = false;
}

bool VoiceSettingsReader::Poll(VoiceParams& out) noexcept {
    bool present = false;
    VoiceParams next = VoiceParams::Bypass();
    std::uint32_t sequence = 0;
    if (base_ != nullptr && proto::HeaderIsCompatible(*proto::HeaderOf(base_))) {
        const proto::VoiceBlock& v = VoiceOf(base_);
        if (LoadAcquire(v.magic) == proto::kVoiceMagic) {
            // Fast path: nothing published since the last consistent read.
            if (polled_ && present_ && LoadAcquire(v.sequence) == sequence_) {
                return false;
            }
            if (!ReadConsistent(v, sequence, next)) {
                return false;  // a write is in progress: keep the previous settings
            }
            present = true;
        }
    }
    const bool changed = !polled_ || present != present_ || !(next == current_);
    polled_ = true;
    present_ = present;
    sequence_ = sequence;
    current_ = next;
    if (changed) {
        out = current_;
    }
    return changed;
}

bool VoiceSettingsReader::MeterRequested(std::uint64_t now_ms, std::uint64_t window_ms) const noexcept {
    return writable_ && Recent(LoadRelaxed(VoiceOf(base_).meter_request_ms), now_ms, window_ms);
}

void VoiceSettingsReader::PublishMeter(const VoiceMeter& meter, std::uint64_t now_ms) noexcept {
    if (!writable_) {
        return;
    }
    proto::VoiceMeterBlock& m = proto::HeaderOf(base_)->voice_meter;
    StoreRelaxed(m.level_db_bits, FloatToBits(meter.level_db));
    StoreRelaxed(m.output_db_bits, FloatToBits(meter.output_db));
    StoreRelaxed(m.reduction_db_bits, FloatToBits(meter.reduction_db));
    StoreRelaxed(m.speech_bits, FloatToBits(meter.speech));
    StoreRelaxed(m.gate_open, meter.gate_open ? 1u : 0u);
    StoreRelaxed(m.active_flags, meter.active_flags);
    StoreRelaxed(m.sample_rate, meter.sample_rate);
    StoreRelaxed(m.channels, meter.channels);
    StoreRelease(m.heartbeat_ms, now_ms);
}

}  // namespace somike::dsp
