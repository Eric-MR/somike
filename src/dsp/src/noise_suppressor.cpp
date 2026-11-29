#include "somike/dsp/noise_suppressor.h"

#include <rnnoise.h>

#include <algorithm>
#include <cmath>
#include <cstring>

#include "somike/dsp/rational_resampler.h"

namespace somike::dsp {

namespace {

constexpr std::uint32_t kRnnoiseRate = 48000;
// RNNoise works on 16-bit sample values held in floats.
constexpr float kToRnnoise = 32768.0f;
constexpr float kFromRnnoise = 1.0f / 32768.0f;
constexpr float kFadeSeconds = 0.020f;

struct DenoiseStateDeleter {
    void operator()(DenoiseState* state) const noexcept { rnnoise_destroy(state); }
};

}  // namespace

struct NoiseSuppressor::Channel {
    std::unique_ptr<DenoiseState, DenoiseStateDeleter> rnn;
    RationalResampler up;    // endpoint rate -> 48 kHz
    RationalResampler down;  // 48 kHz -> endpoint rate
    std::vector<float> pending;  // 48 kHz input that does not fill a frame yet
    std::size_t pending_count = 0;
    std::vector<float> dry;  // the input, delayed like RNNoise's output
    std::size_t dry_pos = 0;
    std::vector<float> fifo;  // endpoint-rate output waiting to be played
    std::size_t fifo_read = 0;
    std::size_t fifo_count = 0;
    float floor = 0.0f;
    float speech = 0.0f;

    void Push(const float* samples, std::size_t count) noexcept {
        const std::size_t capacity = fifo.size();
        for (std::size_t i = 0; i < count; ++i) {
            if (fifo_count == capacity) {  // cannot happen with the sizes below; stay safe
                fifo_read = (fifo_read + 1) % capacity;
                --fifo_count;
            }
            fifo[(fifo_read + fifo_count) % capacity] = samples[i];
            ++fifo_count;
        }
    }

    float Pop() noexcept {
        const float sample = fifo[fifo_read];
        fifo_read = (fifo_read + 1) % fifo.size();
        --fifo_count;
        return sample;
    }
};

NoiseSuppressor::NoiseSuppressor() = default;
NoiseSuppressor::~NoiseSuppressor() = default;

bool NoiseSuppressor::Configure(std::uint32_t sample_rate, std::uint32_t channels,
                                std::uint32_t max_frames) {
    supported_ = false;
    state_.clear();
    if (channels == 0 || channels > kMaxChannels || max_frames == 0 || sample_rate == 0 ||
        rnnoise_get_frame_size() != static_cast<int>(kFrame)) {
        return false;
    }
    std::size_t largest_back = 0;
    for (std::uint32_t c = 0; c < channels; ++c) {
        auto channel = std::make_unique<Channel>();
        if (!channel->up.Configure(sample_rate, kRnnoiseRate) ||
            !channel->down.Configure(kRnnoiseRate, sample_rate)) {
            state_.clear();
            return false;
        }
        channel->rnn.reset(rnnoise_create(nullptr));
        if (!channel->rnn) {
            state_.clear();
            return false;
        }
        channel->pending.assign(kFrame + channel->up.MaxOutput(max_frames), 0.0f);
        channel->dry.assign(kAlgorithmicDelay, 0.0f);
        const std::size_t back = channel->down.MaxOutput(kFrame);
        largest_back = std::max(largest_back, back);
        // Leftover (< one frame's worth) + everything one block can produce.
        const std::size_t frames_per_block = channel->pending.size() / kFrame + 1;
        channel->fifo.assign(std::size_t{max_frames} * 2 + frames_per_block * back + 64, 0.0f);
        state_.push_back(std::move(channel));
    }
    input_.assign(max_frames, 0.0f);
    output_.assign(std::size_t{max_frames} * channels, 0.0f);
    from48_.assign(largest_back, 0.0f);

    sample_rate_ = sample_rate;
    channels_ = channels;
    max_frames_ = max_frames;
    fade_step_ = 1.0f / (kFadeSeconds * static_cast<float>(sample_rate));
    supported_ = true;
    SetStrength(strength_);
    Reset();
    return true;
}

void NoiseSuppressor::SetStrength(float strength) noexcept {
    strength_ = std::clamp(strength, 0.0f, 1.0f);
    // Share of the original signal: none at full strength, about -12 dB at
    // half strength, most of it near zero (a perceptually even slider).
    const float rest = 1.0f - strength_;
    floor_ = rest * rest;
}

void NoiseSuppressor::Reset() noexcept {
    for (auto& channel : state_) {
        // rnnoise_init() zeroes the state, points it at the static model and
        // queries the CPU features: no allocation or locks, so it is fine on
        // the real-time thread.
        rnnoise_init(channel->rnn.get(), nullptr);
        channel->up.Reset();
        channel->down.Reset();
        channel->pending_count = 0;
        std::fill(channel->dry.begin(), channel->dry.end(), 0.0f);
        channel->dry_pos = 0;
        channel->fifo_read = 0;
        channel->fifo_count = 0;
        channel->floor = floor_;
        channel->speech = 0.0f;
    }
    fade_ = 0.0f;
    padding_ = 0;
}

float NoiseSuppressor::speech_probability() const noexcept {
    if (!active() || state_.empty()) {
        return -1.0f;
    }
    float speech = 0.0f;
    for (const auto& channel : state_) {
        speech = std::max(speech, channel->speech);
    }
    return speech;
}

void NoiseSuppressor::ProcessChannel(Channel& ch, std::uint32_t index, std::uint32_t frames) noexcept {
    // To 48 kHz, appended to what is left from the previous block.
    ch.pending_count += ch.up.Process(input_.data(), frames, ch.pending.data() + ch.pending_count);

    std::size_t offset = 0;
    while (ch.pending_count - offset >= kFrame) {
        const float* frame = ch.pending.data() + offset;
        for (std::uint32_t i = 0; i < kFrame; ++i) {
            frame_in_[i] = frame[i] * kToRnnoise;
        }
        ch.speech = rnnoise_process_frame(ch.rnn.get(), frame_out_, frame_in_);
        // Not expected with finite input, but a NaN inside the network would
        // never go away: start over, this frame is silent.
        if (!std::all_of(frame_out_, frame_out_ + kFrame, [](float s) { return std::isfinite(s); })) {
            rnnoise_init(ch.rnn.get(), nullptr);
            std::fill(frame_out_, frame_out_ + kFrame, 0.0f);
            ch.speech = 0.0f;
        }

        // Mix in the time-aligned original by the strength; ramp changes.
        const float from = ch.floor;
        const float to = floor_;
        for (std::uint32_t i = 0; i < kFrame; ++i) {
            const float dry = ch.dry[ch.dry_pos];
            ch.dry[ch.dry_pos] = frame[i];
            ch.dry_pos = ch.dry_pos + 1 == ch.dry.size() ? 0 : ch.dry_pos + 1;
            const float wet = frame_out_[i] * kFromRnnoise;
            const float share = from + (to - from) * static_cast<float>(i + 1) / kFrame;
            mixed_[i] = wet + share * (dry - wet);
        }
        ch.floor = to;

        const std::size_t back = ch.down.Process(mixed_, kFrame, from48_.data());
        ch.Push(from48_.data(), back);
        offset += kFrame;
    }
    if (offset > 0) {
        ch.pending_count -= offset;
        std::memmove(ch.pending.data(), ch.pending.data() + offset, ch.pending_count * sizeof(float));
    }

    // Play `frames`; if the frames are not there yet (block sizes that do not
    // line up with 10 ms frames), start with silence once: that becomes a
    // permanent, minimal extra latency.
    const std::size_t missing = ch.fifo_count < frames ? frames - ch.fifo_count : 0;
    float* out = output_.data() + index;
    for (std::uint32_t f = 0; f < frames; ++f) {
        out[std::size_t{f} * channels_] = f < missing ? 0.0f : ch.Pop();
    }
    if (index == 0) {
        padding_ += static_cast<std::uint32_t>(missing);
    }
}

bool NoiseSuppressor::Process(float* io, std::uint32_t frames) noexcept {
    if (!active() || io == nullptr || frames == 0 || frames > max_frames_) {
        return false;
    }
    for (std::uint32_t c = 0; c < channels_; ++c) {
        for (std::uint32_t f = 0; f < frames; ++f) {
            input_[f] = io[std::size_t{f} * channels_ + c];
        }
        ProcessChannel(*state_[c], c, frames);
    }

    // Cross-fade between the original and the suppressed signal when the
    // suppressor is switched on or off.
    const float target = enabled_ ? 1.0f : 0.0f;
    for (std::uint32_t f = 0; f < frames; ++f) {
        if (fade_ < target) {
            fade_ = std::min(target, fade_ + fade_step_);
        } else if (fade_ > target) {
            fade_ = std::max(target, fade_ - fade_step_);
        }
        float* frame = io + std::size_t{f} * channels_;
        const float* wet = output_.data() + std::size_t{f} * channels_;
        for (std::uint32_t c = 0; c < channels_; ++c) {
            frame[c] += fade_ * (wet[c] - frame[c]);
        }
    }
    if (!enabled_ && fade_ <= 0.0f) {
        Reset();  // a later switch-on starts clean
    }
    return true;
}

}  // namespace somike::dsp
