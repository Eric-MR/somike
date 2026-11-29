// The "hear myself" buffer between the capture and the output thread.
#include "voice_controller.h"

#include <gtest/gtest.h>

#include <algorithm>
#include <cstddef>
#include <memory>
#include <thread>
#include <vector>

namespace somike::app {
namespace {

// Stereo frames numbered from `first`: left = n, right = -n.
std::vector<float> Numbered(std::size_t first, std::size_t count) {
    std::vector<float> frames(count * 2);
    for (std::size_t i = 0; i < count; ++i) {
        frames[2 * i] = static_cast<float>(first + i);
        frames[2 * i + 1] = -static_cast<float>(first + i);
    }
    return frames;
}

TEST(MonitorFifo, KeepsTheOrderAcrossTheWrapAround) {
    MonitorFifo fifo;
    std::size_t written = 0;
    std::size_t read = 0;
    std::vector<float> out(700 * 2);
    for (int round = 0; round < 100; ++round) {  // 70 000 frames, capacity 16 384
        fifo.Push(Numbered(written, 700).data(), 700);
        written += 700;
        ASSERT_EQ(fifo.Pop(out.data(), 700), 700u);
        ASSERT_EQ(out, Numbered(read, 700));
        read += 700;
    }
    EXPECT_EQ(fifo.available(), 0u);
}

TEST(MonitorFifo, ReturnsOnlyWhatIsThere) {
    MonitorFifo fifo;
    fifo.Push(Numbered(0, 100).data(), 100);
    std::vector<float> out(300 * 2, 0.5f);
    EXPECT_EQ(fifo.Pop(out.data(), 300), 100u);
    EXPECT_EQ(out[2 * 99], 99.0f);
    EXPECT_EQ(out[2 * 100], 0.5f) << "the rest stays untouched";
    EXPECT_EQ(fifo.Pop(out.data(), 300), 0u);
}

TEST(MonitorFifo, DropsNewFramesWhenFullAndDiscardsOldOnes) {
    MonitorFifo fifo;
    const std::size_t capacity = MonitorFifo::kCapacity;
    fifo.Push(Numbered(0, capacity + 50).data(), capacity + 50);
    EXPECT_EQ(fifo.available(), capacity);
    fifo.Discard(capacity - 10);
    std::vector<float> out(20 * 2);
    EXPECT_EQ(fifo.Pop(out.data(), 20), 10u);
    EXPECT_EQ(out[0], static_cast<float>(capacity - 10));
    fifo.Discard(1000);  // more than there is
    EXPECT_EQ(fifo.available(), 0u);
}

TEST(MonitorFifo, WorksAcrossTwoThreads) {
    auto fifo = std::make_unique<MonitorFifo>();
    constexpr std::size_t kTotal = 200'000;  // exactly representable as float
    std::thread producer([&] {
        std::size_t sent = 0;
        while (sent < kTotal) {
            const std::size_t count = std::min<std::size_t>(480, kTotal - sent);
            if (MonitorFifo::kCapacity - fifo->available() < count) {
                std::this_thread::yield();
                continue;
            }
            fifo->Push(Numbered(sent, count).data(), count);
            sent += count;
        }
    });
    std::size_t received = 0;
    bool in_order = true;
    std::vector<float> out(441 * 2);
    while (received < kTotal) {
        const std::size_t count = fifo->Pop(out.data(), 441);
        for (std::size_t i = 0; i < count; ++i) {
            in_order = in_order && out[2 * i] == static_cast<float>(received + i) &&
                       out[2 * i + 1] == -static_cast<float>(received + i);
        }
        received += count;
        if (count == 0) {
            std::this_thread::yield();
        }
    }
    producer.join();
    EXPECT_TRUE(in_order);
    EXPECT_EQ(fifo->available(), 0u);
}

}  // namespace
}  // namespace somike::app
