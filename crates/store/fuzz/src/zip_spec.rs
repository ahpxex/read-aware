//! ZIP archives (EPUB, CBZ, DOCX, ODT, zipped FB2) built around fuzzed
//! entries. Plain bytes rarely get past a ZIP reader (every entry carries a
//! CRC), so the targets describe the archive and this writes it, truthfully
//! or with the lies a hostile file tells: declared sizes, checksums, entry
//! counts, and a gigabyte-long entry from a few megabytes of DEFLATE.
use arbitrary::Arbitrary;

use crate::deflate::{crc_run, deflate, deflate_run};
use crate::image_spec::ImageSpec;

/// The most one entry's run may be: past every reader's cap, so a reader that
/// trusts a declared size is caught allocating it.
pub const MAX_RUN: u64 = 1 << 30;
/// A stored (uncompressed) run is written out byte for byte: keep it small.
const MAX_STORED_RUN: u64 = 1 << 20;

/// An entry's bytes.
#[derive(Arbitrary, Debug, Clone)]
pub enum Data {
    Bytes(Vec<u8>),
    /// The target's vocabulary of real contents (a container.xml, an OPF).
    Known(u8),
    /// `len` copies of `byte`; the length is fuzzed on a log scale.
    Run {
        byte: u8,
        len: u32,
        shift: u8,
    },
    Image(ImageSpec),
}

#[derive(Arbitrary, Debug, Clone, Copy)]
pub enum Method {
    Stored,
    Deflated,
    Other(u16),
}

/// What the headers claim about the entry, against what it is.
#[derive(Arbitrary, Debug, Clone, Copy)]
pub enum Claim {
    Truthful,
    Uncompressed(u32),
    Compressed(u32),
    Both(u32, u32),
}

#[derive(Arbitrary, Debug, Clone)]
pub enum Name {
    /// One of the target's names (`META-INF/container.xml`, `docProps/core.xml`).
    Known(u8),
    Free(String),
    /// A known directory with a fuzzed file in it.
    Under(u8, String),
}

#[derive(Arbitrary, Debug, Clone)]
pub struct EntrySpec {
    pub name: Name,
    pub data: Data,
    pub method: Method,
    pub claim: Claim,
    pub crc_lie: Option<u32>,
}

#[derive(Arbitrary, Debug, Clone)]
pub struct ZipSpec {
    pub entries: Vec<EntrySpec>,
    /// A different entry count in the end record.
    pub count_lie: Option<u16>,
    /// A different central directory offset in the end record.
    pub directory_offset_lie: Option<u32>,
    /// Bytes XOR-ed into the finished archive at fuzzed places.
    pub damage: Vec<(u32, u8)>,
}

/// What a target's archives are made of.
pub struct Vocabulary<'a> {
    pub names: &'a [&'a str],
    pub contents: &'a [&'a [u8]],
}

/// One entry, resolved to concrete bytes.
pub struct Entry {
    pub name: Vec<u8>,
    pub data: Contents,
    pub method: Method,
    pub claim: Claim,
    pub crc_lie: Option<u32>,
}

pub enum Contents {
    Bytes(Vec<u8>),
    Run(u8, u64),
}

impl Contents {
    pub fn len(&self) -> u64 {
        match self {
            Contents::Bytes(bytes) => bytes.len() as u64,
            Contents::Run(_, len) => *len,
        }
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
}

pub fn run_length(len: u32, shift: u8) -> u64 {
    (u64::from(len) >> (shift % 33)).min(MAX_RUN)
}

impl Data {
    pub fn resolve(&self, vocabulary: &Vocabulary<'_>) -> Contents {
        match self {
            Data::Bytes(bytes) => Contents::Bytes(bytes.clone()),
            Data::Known(index) => Contents::Bytes(
                vocabulary
                    .contents
                    .get(usize::from(*index) % vocabulary.contents.len().max(1))
                    .map(|bytes| bytes.to_vec())
                    .unwrap_or_default(),
            ),
            Data::Run { byte, len, shift } => Contents::Run(*byte, run_length(*len, *shift)),
            Data::Image(image) => Contents::Bytes(image.build()),
        }
    }
}

impl Name {
    pub fn resolve(&self, vocabulary: &Vocabulary<'_>) -> Vec<u8> {
        let known = |index: u8| {
            vocabulary
                .names
                .get(usize::from(index) % vocabulary.names.len().max(1))
                .copied()
                .unwrap_or("")
        };
        match self {
            Name::Known(index) => known(*index).as_bytes().to_vec(),
            Name::Free(name) => name.as_bytes().to_vec(),
            Name::Under(index, rest) => {
                let base = known(*index);
                let dir = base.rsplit_once('/').map(|(dir, _)| dir).unwrap_or("");
                format!("{dir}/{rest}").into_bytes()
            }
        }
    }
}

impl ZipSpec {
    pub fn entries(&self, vocabulary: &Vocabulary<'_>) -> Vec<Entry> {
        self.entries
            .iter()
            .map(|entry| Entry {
                name: entry.name.resolve(vocabulary),
                data: entry.data.resolve(vocabulary),
                method: entry.method,
                claim: entry.claim,
                crc_lie: entry.crc_lie,
            })
            .collect()
    }

    pub fn build(&self, vocabulary: &Vocabulary<'_>) -> Vec<u8> {
        let entries = self.entries(vocabulary);
        let mut bytes = write_zip(
            &entries,
            self.count_lie.map(usize::from),
            self.directory_offset_lie,
        );
        damage(&mut bytes, &self.damage);
        bytes
    }
}

/// XOR fuzzed bytes into a built file.
pub fn damage(bytes: &mut [u8], edits: &[(u32, u8)]) {
    if bytes.is_empty() {
        return;
    }
    for (offset, value) in edits.iter().take(8) {
        let at = *offset as usize % bytes.len();
        bytes[at] ^= value;
    }
}

/// A truthful entry: the given name, deflated, headers matching the bytes.
pub fn honest(name: &str, bytes: &[u8]) -> Entry {
    Entry {
        name: name.as_bytes().to_vec(),
        data: Contents::Bytes(bytes.to_vec()),
        method: Method::Deflated,
        claim: Claim::Truthful,
        crc_lie: None,
    }
}

fn u16le(out: &mut Vec<u8>, value: u16) {
    out.extend_from_slice(&value.to_le_bytes());
}

fn u32le(out: &mut Vec<u8>, value: u32) {
    out.extend_from_slice(&value.to_le_bytes());
}

/// Write a ZIP archive of `entries`: local headers and data, the central
/// directory, the end record.
pub fn write_zip(
    entries: &[Entry],
    count_lie: Option<usize>,
    directory_offset_lie: Option<u32>,
) -> Vec<u8> {
    let mut out = Vec::new();
    let mut directory = Vec::new();
    for entry in entries.iter().take(512) {
        let (method_code, data, crc, size) = match (&entry.data, entry.method) {
            (Contents::Bytes(bytes), Method::Stored) => (
                0u16,
                bytes.clone(),
                crc32fast::hash(bytes),
                bytes.len() as u64,
            ),
            (Contents::Bytes(bytes), Method::Deflated) => (
                8,
                deflate(bytes),
                crc32fast::hash(bytes),
                bytes.len() as u64,
            ),
            (Contents::Bytes(bytes), Method::Other(code)) => (
                code,
                bytes.clone(),
                crc32fast::hash(bytes),
                bytes.len() as u64,
            ),
            (Contents::Run(byte, len), Method::Stored | Method::Other(_)) => {
                let len = (*len).min(MAX_STORED_RUN);
                let bytes = vec![*byte; len as usize];
                let code = match entry.method {
                    Method::Other(code) => code,
                    _ => 0,
                };
                (code, bytes, crc_run(*byte, len), len)
            }
            (Contents::Run(byte, len), Method::Deflated) => {
                (8, deflate_run(*byte, *len), crc_run(*byte, *len), *len)
            }
        };
        let compressed = data.len() as u64;
        let (declared_compressed, declared_size) = match entry.claim {
            Claim::Truthful => (compressed as u32, size as u32),
            Claim::Uncompressed(size) => (compressed as u32, size),
            Claim::Compressed(compressed) => (compressed, size as u32),
            Claim::Both(compressed, size) => (compressed, size),
        };
        let crc = entry.crc_lie.unwrap_or(crc);
        let name = &entry.name[..entry.name.len().min(u16::MAX as usize)];
        let offset = out.len() as u32;
        // Bit 11: the name is UTF-8 (otherwise readers take it as CP437).
        let flags = if !name.is_ascii() && std::str::from_utf8(name).is_ok() {
            0x800
        } else {
            0
        };

        u32le(&mut out, 0x0403_4b50);
        u16le(&mut out, 20);
        u16le(&mut out, flags);
        u16le(&mut out, method_code);
        u16le(&mut out, 0);
        u16le(&mut out, 0x21);
        u32le(&mut out, crc);
        u32le(&mut out, declared_compressed);
        u32le(&mut out, declared_size);
        u16le(&mut out, name.len() as u16);
        u16le(&mut out, 0);
        out.extend_from_slice(name);
        out.extend_from_slice(&data);

        u32le(&mut directory, 0x0201_4b50);
        u16le(&mut directory, 20);
        u16le(&mut directory, 20);
        u16le(&mut directory, flags);
        u16le(&mut directory, method_code);
        u16le(&mut directory, 0);
        u16le(&mut directory, 0x21);
        u32le(&mut directory, crc);
        u32le(&mut directory, declared_compressed);
        u32le(&mut directory, declared_size);
        u16le(&mut directory, name.len() as u16);
        u16le(&mut directory, 0);
        u16le(&mut directory, 0);
        u16le(&mut directory, 0);
        u16le(&mut directory, 0);
        let directory_attribute = if name.ends_with(b"/") { 0x10 } else { 0 };
        u32le(&mut directory, directory_attribute);
        u32le(&mut directory, offset);
        directory.extend_from_slice(name);
    }
    let directory_offset = out.len() as u32;
    let count = entries.len().min(512);
    out.extend_from_slice(&directory);
    let claimed = count_lie.unwrap_or(count) as u16;
    u32le(&mut out, 0x0605_4b50);
    u16le(&mut out, 0);
    u16le(&mut out, 0);
    u16le(&mut out, claimed);
    u16le(&mut out, claimed);
    u32le(&mut out, directory.len() as u32);
    u32le(&mut out, directory_offset_lie.unwrap_or(directory_offset));
    u16le(&mut out, 0);
    out
}
