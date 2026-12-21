//! Compressed streams for the containers: real compression of fuzzed bytes,
//! and a run of one byte coded directly, so a gigabyte-long entry (a ZIP
//! bomb) costs a few megabytes and milliseconds to build.

/// Raw DEFLATE (a ZIP entry's data).
pub fn deflate(bytes: &[u8]) -> Vec<u8> {
    miniz_oxide::deflate::compress_to_vec(bytes, 1)
}

/// A zlib stream (PNG image data, a MOBI font).
pub fn zlib(bytes: &[u8]) -> Vec<u8> {
    miniz_oxide::deflate::compress_to_vec_zlib(bytes, 1)
}

struct Bits {
    out: Vec<u8>,
    value: u64,
    count: u32,
}

impl Bits {
    fn new() -> Self {
        Self {
            out: Vec::new(),
            value: 0,
            count: 0,
        }
    }

    /// `count` bits of `value`, least significant first.
    fn put(&mut self, value: u32, count: u32) {
        self.value |= u64::from(value) << self.count;
        self.count += count;
        while self.count >= 8 {
            self.out.push(self.value as u8);
            self.value >>= 8;
            self.count -= 8;
        }
    }

    /// A Huffman code, which DEFLATE packs most significant bit first.
    fn code(&mut self, code: u32, length: u32) {
        let reversed = code.reverse_bits() >> (32 - length);
        self.put(reversed, length);
    }

    /// A literal of the fixed code (RFC 1951, 3.2.6).
    fn literal(&mut self, byte: u8) {
        let byte = u32::from(byte);
        if byte < 144 {
            self.code(0x30 + byte, 8);
        } else {
            self.code(0x190 + byte - 144, 9);
        }
    }

    fn finish(mut self) -> Vec<u8> {
        if self.count > 0 {
            self.out.push(self.value as u8);
        }
        self.out
    }
}

/// Raw DEFLATE of `len` copies of `byte`, in one fixed-Huffman block: one
/// literal, then back-references of 258 bytes at distance 1.
pub fn deflate_run(byte: u8, len: u64) -> Vec<u8> {
    let mut bits = Bits::new();
    // BFINAL, then BTYPE 01 (fixed codes).
    bits.put(1, 1);
    bits.put(1, 2);
    if len > 0 {
        bits.literal(byte);
        let mut left = len - 1;
        while left >= 258 {
            // Length 258 is code 285 (8 bits, no extra), distance 1 is code 0.
            bits.code(0xc0 + (285 - 280), 8);
            bits.code(0, 5);
            left -= 258;
        }
        for _ in 0..left {
            bits.literal(byte);
        }
    }
    // End of block.
    bits.code(0, 7);
    bits.finish()
}

/// CRC-32 of `len` copies of `byte`.
pub fn crc_run(byte: u8, len: u64) -> u32 {
    let block = vec![byte; 1 << 16];
    let mut hasher = crc32fast::Hasher::new();
    let mut left = len;
    while left > 0 {
        let take = left.min(block.len() as u64) as usize;
        hasher.update(&block[..take]);
        left -= take as u64;
    }
    hasher.finalize()
}

pub fn adler32(bytes: &[u8]) -> u32 {
    let (mut a, mut b) = (1u32, 0u32);
    for chunk in bytes.chunks(5552) {
        for &byte in chunk {
            a += u32::from(byte);
            b += a;
        }
        a %= 65521;
        b %= 65521;
    }
    (b << 16) | a
}

/// A zlib stream of `len` copies of `byte`.
pub fn zlib_run(byte: u8, len: u64) -> Vec<u8> {
    let mut out = vec![0x78, 0x01];
    out.extend(deflate_run(byte, len));
    out.extend_from_slice(&adler32_run(byte, len).to_be_bytes());
    out
}

/// Adler-32 of `len` copies of `byte`, in closed form: after `i` bytes the
/// low sum is `1 + i·c`, and the high sum adds those up.
pub fn adler32_run(byte: u8, len: u64) -> u32 {
    const MOD: u128 = 65521;
    let (c, n) = (u128::from(byte), u128::from(len));
    let a = (1 + n * c) % MOD;
    let b = (n + c * (n * (n + 1) / 2)) % MOD;
    ((b << 16) | a) as u32
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_coded_run_inflates_to_the_run() {
        for len in [0u64, 1, 2, 257, 258, 259, 1000, 100_000] {
            let inflated =
                miniz_oxide::inflate::decompress_to_vec(&deflate_run(b'x', len)).unwrap();
            assert_eq!(inflated.len() as u64, len);
            assert!(inflated.iter().all(|&byte| byte == b'x'));
            assert_eq!(crc_run(b'x', len), crc32fast::hash(&inflated));
            let zlib = miniz_oxide::inflate::decompress_to_vec_zlib(&zlib_run(b'x', len)).unwrap();
            assert_eq!(zlib, inflated);
            assert_eq!(adler32(&inflated), {
                let tail = &zlib_run(b'x', len);
                u32::from_be_bytes(tail[tail.len() - 4..].try_into().unwrap())
            });
        }
    }
}
