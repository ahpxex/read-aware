//! Palm databases (MOBI, AZW3/KF8) built around fuzzed records: the record
//! table (with lying offsets), PalmDOC-compressed text with trailing entries,
//! HUFF/CDIC tables, font records, and a record 0 carrying MOBI and EXTH
//! headers. The PalmDOC encoder and the HUFF/CDIC expander here are the
//! reference the store's decoders are held to.
use arbitrary::Arbitrary;

use crate::image_spec::ImageSpec;

pub const PDB_HEADER_BYTES: usize = 78;

fn be16(out: &mut Vec<u8>, value: u16) {
    out.extend_from_slice(&value.to_be_bytes());
}

fn be32(out: &mut Vec<u8>, value: u32) {
    out.extend_from_slice(&value.to_be_bytes());
}

/// The database: a header naming its type, the record table, the records.
/// `offset_lies` replaces table entries; `count_lie` the record count.
pub fn write_palm(
    kind: &[u8; 8],
    records: &[Vec<u8>],
    offset_lies: &[(u16, u32)],
    count_lie: Option<u16>,
) -> Vec<u8> {
    let records = &records[..records.len().min(u16::MAX as usize)];
    let mut out = vec![0u8; PDB_HEADER_BYTES];
    out[..9].copy_from_slice(b"fuzz book");
    out[60..68].copy_from_slice(kind);
    let count = count_lie.unwrap_or(records.len() as u16);
    out[76..78].copy_from_slice(&count.to_be_bytes());
    let mut offset = (PDB_HEADER_BYTES + records.len() * 8) as u32;
    let mut table = Vec::with_capacity(records.len() * 8);
    for (index, record) in records.iter().enumerate() {
        let start = offset_lies
            .iter()
            .find(|(at, _)| usize::from(*at) == index)
            .map(|(_, value)| *value)
            .unwrap_or(offset);
        be32(&mut table, start);
        be32(&mut table, (2 * index) as u32);
        offset = offset.saturating_add(record.len() as u32);
    }
    out.extend_from_slice(&table);
    for record in records {
        out.extend_from_slice(record);
    }
    out
}

/// PalmDOC (LZ77) compression, as Calibre's writer codes it: back-references
/// of 3-10 bytes within 2047, a space joined to the character after it, and
/// literal runs of the bytes that would otherwise read as codes.
pub fn palmdoc_compress(input: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(input.len());
    let mut index = 0;
    while index < input.len() {
        let (mut best_length, mut best_distance) = (0, 0);
        for distance in 1..=index.min(2047) {
            let mut length = 0;
            while length < 10
                && index + length < input.len()
                && input[index + length] == input[index + length - distance]
            {
                length += 1;
            }
            if length > best_length {
                best_length = length;
                best_distance = distance;
                if length == 10 {
                    break;
                }
            }
        }
        if best_length >= 3 {
            let pair = 0x8000 | ((best_distance as u16) << 3) | (best_length as u16 - 3);
            be16(&mut out, pair);
            index += best_length;
            continue;
        }
        let byte = input[index];
        if byte == b' '
            && input
                .get(index + 1)
                .is_some_and(|next| (0x40..=0x7f).contains(next))
        {
            out.push(input[index + 1] ^ 0x80);
            index += 2;
            continue;
        }
        if byte == 0 || (0x09..=0x7f).contains(&byte) {
            out.push(byte);
            index += 1;
            continue;
        }
        let start = index;
        while index < input.len()
            && index - start < 8
            && (matches!(input[index], 1..=8) || input[index] >= 0x80)
        {
            index += 1;
        }
        out.push((index - start) as u8);
        out.extend_from_slice(&input[start..index]);
    }
    out
}

/// A backward variable-length integer, as the trailing entries end with one.
fn backward_varint(value: usize) -> Vec<u8> {
    let mut groups = Vec::new();
    let mut rest = value;
    loop {
        groups.push((rest & 0x7f) as u8);
        rest >>= 7;
        if rest == 0 {
            break;
        }
    }
    groups.reverse();
    groups[0] |= 0x80;
    groups
}

/// What follows a text record's text: the tail of a split character (flag
/// bit 0), then one entry per other set flag bit.
#[derive(Arbitrary, Debug, Clone)]
pub struct Trailing {
    pub split: Vec<u8>,
    pub entries: Vec<Vec<u8>>,
}

impl Trailing {
    /// Append the trailing data `flags` calls for to `body`.
    pub fn append(&self, body: &mut Vec<u8>, flags: u32) {
        if flags & 1 != 0 {
            let tail = &self.split[..self.split.len().min(3)];
            body.extend_from_slice(tail);
            body.push(tail.len() as u8);
        }
        for index in 0..(flags >> 1).count_ones() as usize {
            let payload = self.entries.get(index).map(Vec::as_slice).unwrap_or(&[]);
            let payload = &payload[..payload.len().min(64)];
            // The length counts the payload and its own bytes.
            let mut size = payload.len() + 1;
            if backward_varint(size).len() > 1 {
                size += 1;
            }
            body.extend_from_slice(payload);
            body.extend_from_slice(&backward_varint(size));
        }
    }
}

/// Why the reference expansion has no text.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Stop {
    Invalid,
    TooLong,
}

/// HUFF/CDIC tables in which every byte is an 8-bit code for one dictionary
/// entry (or no code at all), and the dictionary: each entry's bytes and
/// whether they are text or codes again.
#[derive(Arbitrary, Debug, Clone)]
pub struct HuffSpec {
    pub codes: Vec<(u8, u8)>,
    pub entries: Vec<(Vec<u8>, bool)>,
}

impl HuffSpec {
    pub fn code_of(&self, byte: u8) -> Option<usize> {
        self.codes
            .iter()
            .find(|(code, _)| *code == byte)
            .map(|(_, entry)| usize::from(*entry))
    }

    fn entries(&self) -> &[(Vec<u8>, bool)] {
        &self.entries[..self.entries.len().min(256)]
    }

    /// The HUFF record and one CDIC record.
    pub fn records(&self) -> [Vec<u8>; 2] {
        let mut huff = b"HUFF".to_vec();
        huff.extend_from_slice(&[0; 4]);
        be32(&mut huff, 24);
        be32(&mut huff, 24 + 1024);
        huff.extend_from_slice(&[0; 8]);
        for byte in 0..=255u8 {
            // Terminal, 8 bits long; the entry is `value - byte`.
            let entry = self
                .code_of(byte)
                .map(|entry| (((entry as u32) + u32::from(byte)) << 8) | 0x80 | 8)
                .unwrap_or(0);
            be32(&mut huff, entry);
        }
        huff.extend_from_slice(&[0; 32 * 8]);

        let entries = self.entries();
        let mut cdic = b"CDIC".to_vec();
        be32(&mut cdic, 16);
        be32(&mut cdic, entries.len() as u32);
        be32(&mut cdic, 8);
        let mut offset = entries.len() * 2;
        let mut data = Vec::new();
        for (value, _) in entries {
            let value = &value[..value.len().min(0x7fff)];
            be16(&mut cdic, offset.min(u16::MAX as usize) as u16);
            offset += 2 + value.len();
        }
        for (value, text) in entries {
            let value = &value[..value.len().min(0x7fff)];
            let head = value.len() as u16 | if *text { 0x8000 } else { 0 };
            be16(&mut data, head);
            data.extend_from_slice(value);
        }
        cdic.extend_from_slice(&data);
        [huff, cdic]
    }

    /// What `input` expands to: the text, or why it has none — a byte
    /// without a code, an entry the dictionary does not hold, or an entry
    /// coded with itself is invalid; past a megabyte the model stops.
    pub fn expand(&self, input: &[u8]) -> Result<Vec<u8>, Stop> {
        let mut stack = Vec::new();
        self.expand_inner(input, &mut stack)
    }

    fn expand_inner(&self, input: &[u8], stack: &mut Vec<usize>) -> Result<Vec<u8>, Stop> {
        let entries = self.entries();
        let mut out = Vec::new();
        for byte in input {
            let entry = self.code_of(*byte).ok_or(Stop::Invalid)?;
            let (value, text) = entries.get(entry).ok_or(Stop::Invalid)?;
            let value = &value[..value.len().min(0x7fff)];
            if *text {
                out.extend_from_slice(value);
            } else {
                if stack.contains(&entry) {
                    return Err(Stop::Invalid);
                }
                stack.push(entry);
                let inner = self.expand_inner(value, stack);
                stack.pop();
                out.extend(inner?);
            }
            if out.len() > 1 << 20 {
                return Err(Stop::TooLong);
            }
        }
        Ok(out)
    }

    /// Whether every dictionary entry sits at an offset the table can address.
    pub fn addressable(&self) -> bool {
        let entries = self.entries();
        let mut offset = entries.len() * 2;
        for (value, _) in entries {
            if offset > u16::MAX as usize {
                return false;
            }
            offset += 2 + value.len().min(0x7fff);
        }
        true
    }
}

/// A `FONT` record around `font`: optionally zlib-compressed, optionally
/// XOR-obfuscated with `key`.
pub fn font_record(font: &[u8], compress: bool, key: &[u8]) -> Vec<u8> {
    let mut data = if compress {
        crate::deflate::zlib(font)
    } else {
        font.to_vec()
    };
    let flags = u32::from(compress) | if key.is_empty() { 0 } else { 0b10 };
    if !key.is_empty() {
        let obfuscated = if key.len() == 16 { 1024 } else { 1040 };
        for (index, byte) in data.iter_mut().take(obfuscated).enumerate() {
            *byte ^= key[index % key.len()];
        }
    }
    let mut record = b"FONT".to_vec();
    be32(&mut record, font.len() as u32);
    be32(&mut record, flags);
    be32(&mut record, 24 + key.len() as u32);
    be32(&mut record, key.len() as u32);
    be32(&mut record, 24);
    record.extend_from_slice(key);
    record.extend_from_slice(&data);
    record
}

/// One EXTH record: a type the extractor reads, or any.
#[derive(Arbitrary, Debug, Clone)]
pub enum ExthKind {
    Author,
    Publisher,
    Description,
    Isbn,
    Subject,
    Published,
    Asin,
    Boundary,
    CoverOffset,
    ThumbnailOffset,
    Title,
    Language,
    Other(u32),
}

impl ExthKind {
    fn code(&self) -> u32 {
        match self {
            ExthKind::Author => 100,
            ExthKind::Publisher => 101,
            ExthKind::Description => 103,
            ExthKind::Isbn => 104,
            ExthKind::Subject => 105,
            ExthKind::Published => 106,
            ExthKind::Asin => 113,
            ExthKind::Boundary => 121,
            ExthKind::CoverOffset => 201,
            ExthKind::ThumbnailOffset => 202,
            ExthKind::Title => 503,
            ExthKind::Language => 524,
            ExthKind::Other(code) => *code,
        }
    }
}

#[derive(Arbitrary, Debug, Clone)]
pub struct ExthRecord {
    pub kind: ExthKind,
    pub payload: Vec<u8>,
    /// A different length field than the record's.
    pub length_lie: Option<u32>,
}

/// Record 0 of a MOBI: PalmDOC header, MOBI header, EXTH, full title.
#[derive(Arbitrary, Debug, Clone)]
pub struct MobiHeader {
    pub compression: u16,
    pub text_records: u16,
    pub utf8: bool,
    pub version: u8,
    pub header_length_lie: Option<u32>,
    pub resource_start: Option<u32>,
    pub exth: Option<Vec<ExthRecord>>,
    pub exth_count_lie: Option<u32>,
    pub title: Vec<u8>,
    pub title_offset_lie: Option<(u32, u32)>,
    pub kf8_flags: bool,
}

pub const MOBI_HEADER_LENGTH: u32 = 232;

impl MobiHeader {
    pub fn build(&self) -> Vec<u8> {
        let mut exth = Vec::new();
        if let Some(records) = &self.exth {
            let records = &records[..records.len().min(64)];
            let body: usize = records.iter().map(|record| 8 + record.payload.len()).sum();
            exth.extend_from_slice(b"EXTH");
            be32(&mut exth, (12 + body) as u32);
            be32(
                &mut exth,
                self.exth_count_lie.unwrap_or(records.len() as u32),
            );
            for record in records {
                be32(&mut exth, record.kind.code());
                be32(
                    &mut exth,
                    record
                        .length_lie
                        .unwrap_or((8 + record.payload.len()) as u32),
                );
                exth.extend_from_slice(&record.payload);
            }
        }
        let title_offset = 16 + MOBI_HEADER_LENGTH as usize + exth.len();
        let mut record = vec![0u8; title_offset];
        record[0..2].copy_from_slice(&self.compression.to_be_bytes());
        record[8..10].copy_from_slice(&self.text_records.to_be_bytes());
        record[10..12].copy_from_slice(&4096u16.to_be_bytes());
        record[16..20].copy_from_slice(b"MOBI");
        record[20..24].copy_from_slice(
            &self
                .header_length_lie
                .unwrap_or(MOBI_HEADER_LENGTH)
                .to_be_bytes(),
        );
        record[24..28].copy_from_slice(&2u32.to_be_bytes());
        let encoding: u32 = if self.utf8 { 65001 } else { 1252 };
        record[28..32].copy_from_slice(&encoding.to_be_bytes());
        record[36..40].copy_from_slice(&u32::from(self.version).to_be_bytes());
        let (offset, length) = self
            .title_offset_lie
            .unwrap_or((title_offset as u32, self.title.len() as u32));
        record[84..88].copy_from_slice(&offset.to_be_bytes());
        record[88..92].copy_from_slice(&length.to_be_bytes());
        record[108..112].copy_from_slice(
            &self
                .resource_start
                .unwrap_or(u32::from(self.text_records) + 1)
                .to_be_bytes(),
        );
        let mut flags: u32 = if self.exth.is_some() { 0b100_0000 } else { 0 };
        if self.kf8_flags {
            flags |= 0b1000_0000_0000;
        }
        record[128..132].copy_from_slice(&flags.to_be_bytes());
        record[16 + MOBI_HEADER_LENGTH as usize..].copy_from_slice(&exth);
        record.extend_from_slice(&self.title);
        record
    }
}

/// A resource record a MOBI carries after its text.
#[derive(Arbitrary, Debug, Clone)]
pub enum Resource {
    Image(ImageSpec),
    Font {
        font: Vec<u8>,
        compress: bool,
        key: Vec<u8>,
    },
    Media {
        audio: bool,
        body: Vec<u8>,
    },
    Bytes(Vec<u8>),
}

impl Resource {
    pub fn build(&self) -> Vec<u8> {
        match self {
            Resource::Image(image) => image.build(),
            Resource::Font {
                font,
                compress,
                key,
            } => font_record(font, *compress, &key[..key.len().min(64)]),
            Resource::Media { audio, body } => {
                let mut record = if *audio { b"AUDI" } else { b"VIDE" }.to_vec();
                record.extend_from_slice(&[0, 0, 0, 12, 0, 0, 0, 0]);
                record.extend_from_slice(body);
                record
            }
            Resource::Bytes(bytes) => bytes.clone(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn backward_varints_count_their_own_bytes() {
        assert_eq!(backward_varint(3), [0x83]);
        assert_eq!(backward_varint(133), [0x81, 0x05]);
    }
}
