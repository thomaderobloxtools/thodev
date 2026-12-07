#include <array>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <iostream>
#include <iterator>
#include <limits>
#include <string>
#include <vector>

namespace {
constexpr std::uint32_t kMaxInputBytes = 64u * 1024u * 1024u;
constexpr std::uint64_t kFixedTailBytes = 94u + 256u + 11u * 4u;

std::uint32_t read_u32_le(const std::uint8_t* p) {
    return static_cast<std::uint32_t>(p[0]) |
           (static_cast<std::uint32_t>(p[1]) << 8) |
           (static_cast<std::uint32_t>(p[2]) << 16) |
           (static_cast<std::uint32_t>(p[3]) << 24);
}

std::uint32_t rotl32(std::uint32_t value, unsigned shift) {
    return (value << shift) | (value >> (32u - shift));
}

void arx_half(std::uint32_t& w0, std::uint32_t& w1,
              std::uint32_t& w2, std::uint32_t& w3,
              std::uint32_t rc1, std::uint32_t rc2) {
    w0 = w0 + w1 + rc1;
    w3 = rotl32(w3 ^ w0, 16);
    w2 = w2 + w3 + rc2;
    w1 = rotl32(w1 ^ w2, 12);
}

std::array<std::uint8_t, 16> stream_block(
    std::uint32_t W0, std::uint32_t W1, std::uint32_t W2,
    std::uint32_t W3, std::uint32_t block,
    std::uint32_t A1, std::uint32_t A2,
    std::uint32_t B1, std::uint32_t B2) {
    std::uint32_t w0 = W0;
    std::uint32_t w1 = W1;
    std::uint32_t w2 = W2 + block * 65579u;
    std::uint32_t w3 = W3;
    arx_half(w0, w1, w2, w3, A1, A2);
    arx_half(w0, w1, w2, w3, B1, B2);
    const std::array<std::uint32_t, 4> words{w0, w1, w2, w3};
    std::array<std::uint8_t, 16> output{};
    for (std::size_t i = 0; i < words.size(); ++i) {
        const std::uint32_t value = words[i];
        output[i * 4] = static_cast<std::uint8_t>(value);
        output[i * 4 + 1] = static_cast<std::uint8_t>(value >> 8);
        output[i * 4 + 2] = static_cast<std::uint8_t>(value >> 16);
        output[i * 4 + 3] = static_cast<std::uint8_t>(value >> 24);
    }
    return output;
}

int fail(const char* message) {
    std::cerr << "tdev-payload-encoder: " << message << '\n';
    return 2;
}
} // namespace

int main() {
    std::ios::sync_with_stdio(false);
    std::cin.tie(nullptr);

    std::vector<std::uint8_t> packet(
        std::istreambuf_iterator<char>(std::cin), std::istreambuf_iterator<char>());
    if (packet.size() < 12) return fail("truncated packet");
    if (std::memcmp(packet.data(), "TDV2", 4) != 0) return fail("invalid packet magic");

    const std::uint32_t input_length = read_u32_le(packet.data() + 4);
    const std::uint32_t alphabet_length = read_u32_le(packet.data() + 8);
    if (input_length == 0 || input_length > kMaxInputBytes) return fail("input length out of range");
    if (alphabet_length != 94) return fail("expected a 94-byte alphabet");

    const std::uint64_t expected_size = 12ull + input_length +
        static_cast<std::uint64_t>(input_length) * 4ull + kFixedTailBytes;
    if (expected_size != packet.size()) return fail("packet size mismatch");

    std::size_t offset = 12;
    const std::uint8_t* input = packet.data() + offset;
    offset += input_length;
    const std::uint8_t* pads = packet.data() + offset;
    offset += static_cast<std::size_t>(input_length) * 4;
    const std::uint8_t* alphabet = packet.data() + offset;
    offset += alphabet_length;
    const std::uint8_t* sbox = packet.data() + offset;
    offset += 256;
    const std::uint8_t* config_bytes = packet.data() + offset;

    std::array<bool, 256> alphabet_seen{};
    for (std::uint32_t i = 0; i < alphabet_length; ++i) {
        const std::uint8_t c = alphabet[i];
        if (alphabet_seen[c]) return fail("alphabet contains duplicate bytes");
        alphabet_seen[c] = true;
    }
    std::array<bool, 256> sbox_seen{};
    for (std::uint32_t i = 0; i < 256; ++i) {
        const std::uint8_t c = sbox[i];
        if (sbox_seen[c]) return fail("S-box is not a permutation");
        sbox_seen[c] = true;
    }

    std::array<std::uint32_t, 11> config{};
    for (std::size_t i = 0; i < config.size(); ++i) {
        config[i] = read_u32_le(config_bytes + i * 4);
    }
    const std::uint32_t W0 = config[0], W1 = config[1], W2 = config[2], W3 = config[3];
    const std::uint32_t dseed = config[4], keyA = config[5], keyB = config[6];
    const std::uint32_t A1 = config[7], A2 = config[8], B1 = config[9], B2 = config[10];

    std::vector<std::uint8_t> output(static_cast<std::size_t>(input_length) * 2);
    std::array<std::uint8_t, 16> keystream{};
    std::uint32_t cached_block = std::numeric_limits<std::uint32_t>::max();
    std::uint64_t previous = dseed;

    for (std::uint32_t i = 0; i < input_length; ++i) {
        const std::uint64_t position = static_cast<std::uint64_t>(i) + 1;
        const std::uint64_t p251 = position % 251;
        const std::uint64_t diffusion = (
            keyA + ((position % 65536) * 31) % 256 +
            (((p251 * p251) % 251) * keyB) % 251) % 256;
        const std::uint64_t mixed = (input[i] + diffusion + previous) % 256;
        const std::uint8_t d = static_cast<std::uint8_t>(mixed);
        previous = (previous + static_cast<std::uint64_t>(d) * 31 +
            p251 * 17 + static_cast<std::uint64_t>(dseed) * 7) % 65537;

        const std::uint32_t block = i / 16;
        if (block != cached_block) {
            keystream = stream_block(W0, W1, W2, W3, block, A1, A2, B1, B2);
            cached_block = block;
        }

        const std::uint8_t streamed = static_cast<std::uint8_t>(
            (static_cast<unsigned>(d) + keystream[i % 16]) & 0xffu);
        const std::uint8_t encoded = sbox[streamed];
        const std::uint32_t pad = read_u32_le(pads + static_cast<std::size_t>(i) * 4);
        const std::uint32_t max_pad = (94u * 94u - 1u - encoded) / 256u;
        const std::uint32_t packed = encoded + (pad % (max_pad + 1u)) * 256u;
        const std::uint32_t high = packed / 94u;
        const std::uint32_t low = packed % 94u;
        output[static_cast<std::size_t>(i) * 2] = alphabet[high];
        output[static_cast<std::size_t>(i) * 2 + 1] = alphabet[low];
    }

    if (std::fwrite(output.data(), 1, output.size(), stdout) != output.size()) {
        return fail("could not write complete output");
    }
    return 0;
}
