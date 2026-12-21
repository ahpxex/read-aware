//! Images a book carries as its cover or pages: well-formed PNGs of fuzzed
//! dimensions (cheap to build at any size, so a tiny file can claim a huge
//! picture), and fuzzed bytes behind each format's signature.
use arbitrary::Arbitrary;

use crate::deflate::{zlib, zlib_run};

#[derive(Arbitrary, Debug, Clone, Copy)]
pub enum Signature {
    Jpeg,
    Png,
    Gif,
    Bmp,
    Webp,
    Svg,
}

#[derive(Arbitrary, Debug, Clone)]
pub enum PngData {
    /// Every row filtered with None and every sample zero: the image the
    /// header describes, in a stream of a few bytes per 258.
    Blank,
    /// The same, but `len` bytes of it (short or long).
    Run {
        byte: u8,
        len: u32,
    },
    Bytes(Vec<u8>),
}

#[derive(Arbitrary, Debug, Clone)]
pub struct PngSpec {
    pub width: u16,
    pub height: u16,
    /// Multiplies both sides: a picture far past any cover.
    pub scale: u8,
    pub color: u8,
    pub sixteen_bit: bool,
    pub data: PngData,
}

#[derive(Arbitrary, Debug, Clone)]
pub enum ImageSpec {
    Png(PngSpec),
    Signed(Signature, Vec<u8>),
    Svg(String),
}

fn chunk(out: &mut Vec<u8>, kind: &[u8; 4], data: &[u8]) {
    out.extend_from_slice(&(data.len() as u32).to_be_bytes());
    let mut hasher = crc32fast::Hasher::new();
    hasher.update(kind);
    hasher.update(data);
    out.extend_from_slice(kind);
    out.extend_from_slice(data);
    out.extend_from_slice(&hasher.finalize().to_be_bytes());
}

impl PngSpec {
    pub fn build(&self) -> Vec<u8> {
        let scale = u32::from(self.scale % 8).max(1);
        let width = u32::from(self.width).saturating_mul(scale);
        let height = u32::from(self.height).saturating_mul(scale);
        // Grey, RGB, palette, grey + alpha, RGBA.
        let (color, samples) =
            [(0u8, 1u64), (2, 3), (3, 1), (4, 2), (6, 4)][usize::from(self.color % 5)];
        let depth = if self.sixteen_bit && color != 3 {
            16
        } else {
            8
        };
        let mut out = b"\x89PNG\r\n\x1a\n".to_vec();
        let mut header = Vec::with_capacity(13);
        header.extend_from_slice(&width.to_be_bytes());
        header.extend_from_slice(&height.to_be_bytes());
        header.extend_from_slice(&[depth, color, 0, 0, 0]);
        chunk(&mut out, b"IHDR", &header);
        if color == 3 {
            let palette: Vec<u8> = (0..=255u8)
                .flat_map(|value| [value, value, value])
                .collect();
            chunk(&mut out, b"PLTE", &palette);
        }
        let row = 1 + u64::from(width) * samples * u64::from(depth / 8);
        let data = match &self.data {
            // Past any decoder's allocation limit, the length no longer matters.
            PngData::Blank => zlib_run(0, (row * u64::from(height)).min(1 << 31)),
            PngData::Run { byte, len } => zlib_run(*byte, u64::from(*len) % (1 << 28)),
            PngData::Bytes(bytes) => zlib(bytes),
        };
        chunk(&mut out, b"IDAT", &data);
        chunk(&mut out, b"IEND", &[]);
        out
    }
}

impl ImageSpec {
    pub fn build(&self) -> Vec<u8> {
        match self {
            ImageSpec::Png(png) => png.build(),
            ImageSpec::Signed(signature, body) => {
                let mut out = match signature {
                    Signature::Jpeg => vec![0xff, 0xd8, 0xff],
                    Signature::Png => b"\x89PNG\r\n\x1a\n".to_vec(),
                    Signature::Gif => b"GIF89a".to_vec(),
                    Signature::Bmp => b"BM".to_vec(),
                    Signature::Webp => b"RIFF\0\0\0\0WEBPVP8 ".to_vec(),
                    Signature::Svg => b"<svg xmlns=\"http://www.w3.org/2000/svg\">".to_vec(),
                };
                out.extend_from_slice(body);
                out
            }
            ImageSpec::Svg(text) => format!("<svg>{text}</svg>").into_bytes(),
        }
    }
}

/// A small, valid cover-sized PNG: what a well-made book holds.
pub fn cover_png(width: u16, height: u16) -> Vec<u8> {
    PngSpec {
        width,
        height,
        scale: 1,
        color: 1,
        sixteen_bit: false,
        data: PngData::Blank,
    }
    .build()
}
