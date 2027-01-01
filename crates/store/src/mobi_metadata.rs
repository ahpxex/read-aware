//! Import-time metadata for the PalmDB family: MOBI 6, KF8 (AZW3), and the
//! "combo" files that carry both.
//!
//! Only record 0 (the headers plus EXTH block) and, at most, the one resource
//! record holding the cover are read — the compressed book text is never
//! touched. The header walk deliberately mirrors `MOBI.open()` in the vendored
//! engine (`apps/web/public/foliate-js/mobi.js`), including its choice to open
//! a combo file's KF8 half, so the shelf shows what the reader will show.

use std::{
    fs::File,
    io::{Read, Seek, SeekFrom},
    path::Path,
};

use crate::metadata::{
    clean, cover_image, plain_text, published_date, unescape_entities, BookMetadata,
    DescriptiveFields,
};

/// Headers plus EXTH; well short of where the text records begin.
const MAX_RECORD_BYTES: u64 = 256 * 1024;
const MAX_COVER_BYTES: u64 = 20 * 1024 * 1024;
const NOT_SET: u32 = 0xffff_ffff;

const EXTH_AUTHOR: u32 = 100;
const EXTH_BOUNDARY: u32 = 121;
const EXTH_COVER_OFFSET: u32 = 201;
const EXTH_THUMBNAIL_OFFSET: u32 = 202;
const EXTH_TITLE: u32 = 503;
const EXTH_PUBLISHER: u32 = 101;
const EXTH_DESCRIPTION: u32 = 103;
const EXTH_ISBN: u32 = 104;
const EXTH_SUBJECT: u32 = 105;
const EXTH_PUBLISHED: u32 = 106;
const EXTH_ASIN: u32 = 113;
const EXTH_LANGUAGE: u32 = 524;
const EXTH_ASIN_ALT: u32 = 504;

struct Palm {
    file: File,
    /// Byte range of each PDB record, in file order.
    records: Vec<(u64, u64)>,
}

/// Resource records the coverless fallback inspects, from the first one.
const FALLBACK_RESOURCE_RECORDS: usize = 48;

struct Headers {
    title: Option<String>,
    author: Option<String>,
    version: u32,
    resource_start: u32,
    boundary: Option<u32>,
    cover_offset: Option<u32>,
    fields: DescriptiveFields,
}

impl Palm {
    fn open(path: &Path) -> Result<Self, String> {
        let mut file = File::open(path)
            .map_err(|error| format!("Failed to open {}: {error}", path.display()))?;
        let size = file.metadata().map_err(|error| error.to_string())?.len();

        let mut header = [0u8; 78];
        file.read_exact(&mut header)
            .map_err(|_| "File is too short to be a PalmDB book".to_owned())?;
        let count = u16::from_be_bytes([header[76], header[77]]) as usize;
        if count == 0 {
            return Err("PalmDB container holds no records".into());
        }

        // Cut short, a book still has the records before the cut, as in `palm_book.rs`.
        let mut list = Vec::with_capacity(count * 8);
        (&mut file)
            .take((count * 8) as u64)
            .read_to_end(&mut list)
            .map_err(|error| error.to_string())?;
        let starts: Vec<u64> = (0..list.len() / 8)
            .map(|index| {
                let at = index * 8;
                u32::from_be_bytes([list[at], list[at + 1], list[at + 2], list[at + 3]]) as u64
            })
            .collect();
        let records = starts
            .iter()
            .enumerate()
            .map(|(index, start)| {
                let end = starts.get(index + 1).copied().unwrap_or(size);
                let start = (*start).min(size);
                (start, end.max(start).min(size))
            })
            .collect();

        Ok(Self { file, records })
    }

    fn record_count(&self) -> usize {
        self.records.len()
    }

    fn read_record(&mut self, index: usize, max_bytes: u64) -> Result<Vec<u8>, String> {
        let (start, end) = *self
            .records
            .get(index)
            .ok_or_else(|| format!("PalmDB record {index} is out of range"))?;
        let length = (end - start).min(max_bytes) as usize;
        self.file
            .seek(SeekFrom::Start(start))
            .map_err(|error| error.to_string())?;
        let mut bytes = vec![0u8; length];
        self.file
            .read_exact(&mut bytes)
            .map_err(|error| error.to_string())?;
        Ok(bytes)
    }
}

fn read_u32(bytes: &[u8], offset: usize) -> Option<u32> {
    let slice = bytes.get(offset..offset + 4)?;
    Some(u32::from_be_bytes([slice[0], slice[1], slice[2], slice[3]]))
}

fn parse_headers(record: &[u8]) -> Result<Headers, String> {
    // PalmDOC header occupies the first 16 bytes; the MOBI header follows.
    if record.get(16..20) != Some(b"MOBI") {
        return Err("Missing MOBI header".into());
    }
    let mobi_length = read_u32(record, 20).ok_or("Truncated MOBI header")?;
    let encoding = read_u32(record, 28).unwrap_or(65001);
    let version = read_u32(record, 36).unwrap_or(0);
    let title_offset = read_u32(record, 84).unwrap_or(0) as usize;
    let title_length = read_u32(record, 88).unwrap_or(0) as usize;
    let resource_start = read_u32(record, 108).unwrap_or(NOT_SET);
    let exth_flag = read_u32(record, 128).unwrap_or(0);

    let header_title = record
        .get(title_offset..title_offset.saturating_add(title_length))
        .and_then(|bytes| clean(decode(bytes, encoding)));

    let mut headers = Headers {
        title: header_title,
        author: None,
        version,
        resource_start,
        boundary: None,
        cover_offset: None,
        fields: DescriptiveFields::default(),
    };

    if exth_flag & 0b100_0000 != 0 {
        let start = mobi_length as usize + 16;
        read_exth(record, start, encoding, &mut headers);
    }
    Ok(headers)
}

fn read_exth(record: &[u8], start: usize, encoding: u32, headers: &mut Headers) {
    if record.get(start..start + 4) != Some(b"EXTH") {
        return;
    }
    let Some(count) = read_u32(record, start + 8) else {
        return;
    };
    let mut offset = start + 12;
    let mut thumbnail = None;
    for _ in 0..count {
        let Some(kind) = read_u32(record, offset) else {
            break;
        };
        let Some(length) = read_u32(record, offset + 4) else {
            break;
        };
        if length < 8 {
            break;
        }
        let data = match record.get(offset + 8..offset + length as usize) {
            Some(data) => data,
            None => break,
        };
        match kind {
            EXTH_TITLE => headers.title = clean(unescape_entities(&decode(data, encoding))),
            EXTH_AUTHOR => {
                let author = clean(unescape_entities(&decode(data, encoding)));
                if headers.author.is_none() {
                    headers.author.clone_from(&author);
                }
                headers.fields.authors.extend(author);
            }
            EXTH_PUBLISHER if headers.fields.publisher.is_none() => {
                headers.fields.publisher = clean(unescape_entities(&decode(data, encoding)));
            }
            EXTH_DESCRIPTION if headers.fields.description.is_none() => {
                headers.fields.description = plain_text(&decode(data, encoding));
            }
            EXTH_ISBN => headers
                .fields
                .add_identifier("isbn", &decode(data, encoding)),
            EXTH_ASIN | EXTH_ASIN_ALT => headers
                .fields
                .add_identifier("asin", &decode(data, encoding)),
            EXTH_SUBJECT => headers
                .fields
                .subjects
                .extend(clean(unescape_entities(&decode(data, encoding)))),
            EXTH_PUBLISHED if headers.fields.published.is_none() => {
                headers.fields.published = published_date(&decode(data, encoding));
            }
            EXTH_LANGUAGE if headers.fields.language.is_none() => {
                headers.fields.language = clean(decode(data, encoding));
            }
            EXTH_BOUNDARY => headers.boundary = read_u32(data, 0),
            EXTH_COVER_OFFSET => headers.cover_offset = read_u32(data, 0),
            EXTH_THUMBNAIL_OFFSET => thumbnail = read_u32(data, 0),
            _ => {}
        }
        offset += length as usize;
    }
    // A cover proper is preferred; the thumbnail is the documented fallback.
    if headers
        .cover_offset
        .filter(|value| *value < NOT_SET)
        .is_none()
    {
        headers.cover_offset = thumbnail;
    }
}

/// A field in the code page the header names, unless its bytes are UTF-8:
/// converters write that and leave another name in the header (`decodeField`
/// in the engine).
fn decode(bytes: &[u8], encoding: u32) -> String {
    let declared = encoding_rs::Encoding::for_label(code_page_label(encoding).as_bytes());
    match (std::str::from_utf8(bytes), declared) {
        (Err(_), Some(declared)) => declared.decode_without_bom_handling(bytes).0.into_owned(),
        _ => String::from_utf8_lossy(bytes).into_owned(),
    }
}

/// A Windows code page by its name on the web, the engine's `MOBI_ENCODING`;
/// any other is read as UTF-8.
fn code_page_label(code_page: u32) -> String {
    match code_page {
        874 | 1250..=1258 => format!("windows-{code_page}"),
        932 => "shift_jis".into(),
        936 => "gbk".into(),
        949 => "euc-kr".into(),
        950 => "big5".into(),
        20866 => "koi8-r".into(),
        21866 => "koi8-u".into(),
        54936 => "gb18030".into(),
        _ => "utf-8".into(),
    }
}

pub fn extract_mobi_metadata_from_path(path: &Path) -> Result<BookMetadata, String> {
    let mut palm = Palm::open(path)?;
    let record_zero = palm.read_record(0, MAX_RECORD_BYTES)?;
    let base = parse_headers(&record_zero)?;
    // The resource base stays the one declared by record 0 even for a combo
    // file — the same choice the engine makes when it loads cover resources.
    let resource_start = base.resource_start;

    let mut headers = base;
    if headers.version < 8 {
        if let Some(boundary) = headers.boundary.filter(|value| *value < NOT_SET) {
            // A combo MOBI/KF8: the engine opens the KF8 half, so its metadata
            // is the metadata the reader will show.
            if let Ok(record) = palm.read_record(boundary as usize, MAX_RECORD_BYTES) {
                if let Ok(kf8) = parse_headers(&record) {
                    headers = kf8;
                }
            }
        }
    }

    let cover = headers
        .cover_offset
        .filter(|offset| *offset < NOT_SET)
        .filter(|_| resource_start < NOT_SET)
        .and_then(|offset| {
            let index = resource_start.checked_add(offset)? as usize;
            let bytes = palm.read_record(index, MAX_COVER_BYTES).ok()?;
            cover_image(bytes)
        });
    // No declared cover: the first sizeable image among the resource records
    // (they follow the text records in book order, so this is the first
    // picture a reader would meet).
    let cover = cover.or_else(|| {
        if resource_start == NOT_SET {
            return None;
        }
        let first = resource_start as usize;
        let last = first
            .saturating_add(FALLBACK_RESOURCE_RECORDS)
            .min(palm.record_count());
        (first..last).find_map(|index| {
            let bytes = palm.read_record(index, MAX_COVER_BYTES).ok()?;
            crate::covers::plausible_cover(&bytes)
                .then(|| cover_image(bytes))
                .flatten()
        })
    });

    Ok(BookMetadata {
        title: headers.title,
        author: headers.author,
        cover,
        fields: headers.fields,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use tempfile::tempdir;

    const MOBI_HEADER_LENGTH: u32 = 232;

    struct ExthRecord {
        kind: u32,
        payload: Vec<u8>,
    }

    fn exth(records: &[ExthRecord]) -> Vec<u8> {
        let body_length: usize = records.iter().map(|record| 8 + record.payload.len()).sum();
        let mut bytes = Vec::with_capacity(12 + body_length);
        bytes.extend_from_slice(b"EXTH");
        bytes.extend_from_slice(&((12 + body_length) as u32).to_be_bytes());
        bytes.extend_from_slice(&(records.len() as u32).to_be_bytes());
        for record in records {
            bytes.extend_from_slice(&record.kind.to_be_bytes());
            bytes.extend_from_slice(&((8 + record.payload.len()) as u32).to_be_bytes());
            bytes.extend_from_slice(&record.payload);
        }
        bytes
    }

    fn record_zero(version: u32, title: &str, records: &[ExthRecord]) -> Vec<u8> {
        let exth_bytes = if records.is_empty() {
            Vec::new()
        } else {
            exth(records)
        };
        let title_offset = 16 + MOBI_HEADER_LENGTH as usize + exth_bytes.len();
        let mut record = vec![0u8; title_offset + title.len()];
        record[16..20].copy_from_slice(b"MOBI");
        record[20..24].copy_from_slice(&MOBI_HEADER_LENGTH.to_be_bytes());
        record[28..32].copy_from_slice(&65001u32.to_be_bytes());
        record[36..40].copy_from_slice(&version.to_be_bytes());
        record[84..88].copy_from_slice(&(title_offset as u32).to_be_bytes());
        record[88..92].copy_from_slice(&(title.len() as u32).to_be_bytes());
        // Resource records start right after record 0 and the text record.
        record[108..112].copy_from_slice(&2u32.to_be_bytes());
        record[128..132]
            .copy_from_slice(&if records.is_empty() { 0u32 } else { 0b100_0000 }.to_be_bytes());
        if !exth_bytes.is_empty() {
            record[16 + MOBI_HEADER_LENGTH as usize..title_offset].copy_from_slice(&exth_bytes);
        }
        record[title_offset..].copy_from_slice(title.as_bytes());
        record
    }

    fn write_palm(path: &Path, records: &[Vec<u8>]) {
        let mut bytes = vec![0u8; 78];
        bytes[60..64].copy_from_slice(b"BOOK");
        bytes[64..68].copy_from_slice(b"MOBI");
        bytes[76..78].copy_from_slice(&(records.len() as u16).to_be_bytes());
        let mut offset = 78 + records.len() * 8;
        for record in records {
            bytes.extend_from_slice(&(offset as u32).to_be_bytes());
            bytes.extend_from_slice(&[0, 0, 0, 0]);
            offset += record.len();
        }
        for record in records {
            bytes.extend_from_slice(record);
        }
        File::create(path).unwrap().write_all(&bytes).unwrap();
    }

    const JPEG: [u8; 6] = [0xff, 0xd8, 0xff, 0xe0, 0x01, 0x02];

    #[test]
    fn reads_title_author_and_cover_without_touching_text_records() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("book.mobi");
        let zero = record_zero(
            6,
            "Header Title",
            &[
                ExthRecord {
                    kind: EXTH_TITLE,
                    payload: b"EXTH &amp; Title".to_vec(),
                },
                ExthRecord {
                    kind: EXTH_AUTHOR,
                    payload: b"A. Writer".to_vec(),
                },
                ExthRecord {
                    kind: EXTH_COVER_OFFSET,
                    payload: 0u32.to_be_bytes().to_vec(),
                },
            ],
        );
        // record 1 is book text, record 2 is the first resource (the cover).
        write_palm(&path, &[zero, vec![b'x'; 4096], JPEG.to_vec()]);

        let metadata = extract_mobi_metadata_from_path(&path).unwrap();
        assert_eq!(metadata.title.as_deref(), Some("EXTH & Title"));
        assert_eq!(metadata.author.as_deref(), Some("A. Writer"));
        assert_eq!(metadata.cover.unwrap().mime, "image/jpeg");
    }

    #[test]
    fn falls_back_to_the_palmdb_title_when_there_is_no_exth() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("book.mobi");
        write_palm(
            &path,
            &[record_zero(6, "Header Title", &[]), vec![b'x'; 16]],
        );

        let metadata = extract_mobi_metadata_from_path(&path).unwrap();
        assert_eq!(metadata.title.as_deref(), Some("Header Title"));
        assert_eq!(metadata.author, None);
        assert_eq!(metadata.cover, None);
    }

    #[test]
    fn a_combo_file_reports_the_kf8_halfs_metadata() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("book.mobi");
        let zero = record_zero(
            6,
            "MOBI 6 Title",
            &[
                ExthRecord {
                    kind: EXTH_TITLE,
                    payload: b"MOBI 6 Title".to_vec(),
                },
                ExthRecord {
                    kind: EXTH_BOUNDARY,
                    payload: 2u32.to_be_bytes().to_vec(),
                },
            ],
        );
        let kf8 = record_zero(
            8,
            "KF8 Title",
            &[ExthRecord {
                kind: EXTH_TITLE,
                payload: b"KF8 Title".to_vec(),
            }],
        );
        write_palm(&path, &[zero, vec![b'x'; 32], kf8]);

        let metadata = extract_mobi_metadata_from_path(&path).unwrap();
        assert_eq!(metadata.title.as_deref(), Some("KF8 Title"));
    }

    #[test]
    fn a_book_without_a_declared_cover_uses_its_first_sizeable_resource_image() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("book.mobi");
        let mut picture = std::io::Cursor::new(Vec::new());
        image::RgbImage::from_pixel(240, 320, image::Rgb([1, 2, 3]))
            .write_to(&mut picture, image::ImageFormat::Png)
            .unwrap();
        let picture = picture.into_inner();
        let mut ornament = std::io::Cursor::new(Vec::new());
        image::RgbImage::from_pixel(20, 20, image::Rgb([1, 2, 3]))
            .write_to(&mut ornament, image::ImageFormat::Png)
            .unwrap();
        // No EXTH cover offset at all; resources start at record 2: a font,
        // an ornament, then the picture.
        let zero = record_zero(6, "Title", &[]);
        write_palm(
            &path,
            &[
                zero,
                vec![b'x'; 16],
                b"FONT\0\0\0\0".to_vec(),
                ornament.into_inner(),
                picture.clone(),
            ],
        );

        let metadata = extract_mobi_metadata_from_path(&path).unwrap();
        assert_eq!(metadata.cover.unwrap().bytes, picture);
    }

    #[test]
    fn a_non_image_resource_is_not_offered_as_a_cover() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("book.mobi");
        let zero = record_zero(
            6,
            "Title",
            &[ExthRecord {
                kind: EXTH_COVER_OFFSET,
                payload: 0u32.to_be_bytes().to_vec(),
            }],
        );
        write_palm(&path, &[zero, vec![b'x'; 16], b"FONT\0\0\0\0".to_vec()]);

        assert_eq!(extract_mobi_metadata_from_path(&path).unwrap().cover, None);
    }
}
