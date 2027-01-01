//! A book's ZIP file, opened even when it has lost its directory.
//!
//! A ZIP lists its entries at its end, so a download that broke off has every
//! entry but the last and no list of them, and nothing opens it. Each entry
//! also says what it is where it lies; from that the list is made again and
//! read as if it stood after the file, which stays as it is.
//!
//! Mirrors `zip-directory.ts` in foliate-js, which does it for the archives the
//! webview unpacks itself; `zip_directory_cases.json` holds both to the same
//! bytes.

use std::{
    fs::File,
    io::{self, BufReader, Read, Seek, SeekFrom},
    path::Path,
};

use zip::{result::ZipError, ZipArchive};

const ENTRY: u32 = 0x0403_4b50;
const LISTED: u32 = 0x0201_4b50;
const END: u32 = 0x0605_4b50;
const DESCRIPTOR: u32 = 0x0807_4b50;
const ENTRY_BYTES: u64 = 30;
/// The entry's sizes and checksum follow its data.
const SIZES_FOLLOW: u16 = 0x8;
/// The size is in the extra field, as eight bytes.
const LONG: u32 = u32::MAX;

/// A file with what was made again of its directory after it.
pub(crate) struct ZipSource {
    file: File,
    length: u64,
    directory: Vec<u8>,
    at: u64,
}

impl Read for ZipSource {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        let read = if self.at < self.length {
            // The file may have been cut since it was measured: then it ends here.
            let wanted = buffer
                .len()
                .min(usize::try_from(self.length - self.at).unwrap_or(usize::MAX));
            self.file.read(&mut buffer[..wanted])?
        } else {
            let from = usize::try_from(self.at - self.length)
                .unwrap_or(usize::MAX)
                .min(self.directory.len());
            (&self.directory[from..]).read(buffer)?
        };
        self.at += read as u64;
        Ok(read)
    }
}

impl Seek for ZipSource {
    fn seek(&mut self, to: SeekFrom) -> io::Result<u64> {
        let (base, offset) = match to {
            SeekFrom::Start(at) => (at, 0),
            SeekFrom::Current(offset) => (self.at, offset),
            SeekFrom::End(offset) => (self.length + self.directory.len() as u64, offset),
        };
        let at = base
            .checked_add_signed(offset)
            .ok_or_else(|| io::Error::from(io::ErrorKind::InvalidInput))?;
        self.file.seek(SeekFrom::Start(at.min(self.length)))?;
        self.at = at;
        Ok(at)
    }
}

/// Opens the ZIP at `path`; with its directory made again when it has none that can be read.
pub(crate) fn open_zip(path: &Path) -> Result<ZipArchive<ZipSource>, ZipError> {
    let source = |directory| -> io::Result<ZipSource> {
        let file = File::open(path)?;
        Ok(ZipSource {
            length: file.metadata()?.len(),
            file,
            directory,
            at: 0,
        })
    };
    let error = match ZipArchive::new(source(Vec::new())?) {
        Err(error) if is_damage(&error) => error,
        opened => return opened,
    };
    let file = File::open(path)?;
    let length = file.metadata()?.len();
    match rebuild_directory(file, length)? {
        Some(directory) => ZipArchive::new(source(directory)?),
        None => Err(error),
    }
}

/// Whether the file was read and is not what it should be, which reading it again would not change.
fn is_damage(error: &ZipError) -> bool {
    match error {
        ZipError::InvalidArchive(_) => true,
        ZipError::Io(error) => error.kind() == io::ErrorKind::UnexpectedEof,
        _ => false,
    }
}

struct Found {
    at: u32,
    /// Version needed, flags, method, time and date, as they stand before the entry.
    about: [u8; 10],
    name: Vec<u8>,
    size: u32,
    full_size: u32,
    checksum: u32,
}

/// The records to put after the file so that it is a whole ZIP; `None` when there is no entry in it.
fn rebuild_directory(file: impl Read + Seek, length: u64) -> io::Result<Option<Vec<u8>>> {
    // No offset in a directory of this kind reaches further.
    if length > u64::from(LONG) {
        return Ok(None);
    }
    let found = Scan {
        file: BufReader::with_capacity(1 << 16, file),
        length,
        at: 0,
    }
    .entries()?;
    if found.is_empty() {
        return Ok(None);
    }
    let mut records = Vec::new();
    for entry in &found {
        records.extend(LISTED.to_le_bytes());
        records.extend(20u16.to_le_bytes());
        records.extend(entry.about);
        for value in [entry.checksum, entry.size, entry.full_size] {
            records.extend(value.to_le_bytes());
        }
        records.extend((entry.name.len() as u16).to_le_bytes());
        records.extend([0; 12]);
        records.extend(entry.at.to_le_bytes());
        records.extend(&entry.name);
    }
    let size = records.len() as u32;
    records.extend(END.to_le_bytes());
    records.extend([0; 4]);
    records.extend((found.len() as u16).to_le_bytes());
    records.extend((found.len() as u16).to_le_bytes());
    records.extend(size.to_le_bytes());
    records.extend((length as u32).to_le_bytes());
    records.extend([0; 2]);
    Ok(Some(records))
}

struct Scan<R: Read + Seek> {
    file: BufReader<R>,
    length: u64,
    at: u64,
}

impl<R: Read + Seek> Scan<R> {
    fn entries(&mut self) -> io::Result<Vec<Found>> {
        let mut found = Vec::new();
        // One entry whose end cannot be told from its sizes is enough to stop
        // asking: looking for the end of each of them through the whole file
        // would never be done.
        let mut sizes_tell = true;
        let mut next = self.next_record(0)?;
        while let Some(at) = next {
            if found.len() >= 0xffff {
                break;
            }
            let mut head = [0; ENTRY_BYTES as usize];
            self.read(at, &mut head)?;
            if u32_at(&head, 0) != ENTRY {
                break;
            }
            let (name_length, extra_length) = (u16_at(&head, 26), u16_at(&head, 28));
            let start = at + ENTRY_BYTES + u64::from(name_length) + u64::from(extra_length);
            if start > self.length {
                break;
            }
            let mut name = vec![0; usize::from(name_length)];
            self.read(at + ENTRY_BYTES, &mut name)?;
            let mut checksum = u32_at(&head, 14);
            let mut size = u64::from(u32_at(&head, 18));
            let mut full_size = u32_at(&head, 22);
            if size == u64::from(LONG) || full_size == LONG {
                let mut extra = vec![0; usize::from(extra_length)];
                self.read(start - u64::from(extra_length), &mut extra)?;
                if let Some((full, packed)) = long_sizes(&extra) {
                    (full_size, size) = (full, packed);
                }
            }
            if size == 0 && u16_at(&head, 6) & SIZES_FOLLOW != 0 {
                let first = self.next_record(start)?.unwrap_or(self.length);
                let mut told = self.descriptor_before(start, first)?;
                let mut end = first;
                while sizes_tell && told.is_none() && end < self.length {
                    end = self.next_record(end + 4)?.unwrap_or(self.length);
                    told = self.descriptor_before(start, end)?;
                }
                if told.is_none() && first < self.length {
                    sizes_tell = false;
                }
                (size, full_size, checksum) = told.unwrap_or((first - start, 0, 0));
            } else if !self.is_record(start + size)? {
                // A size that leads to no other record is believed only as far as the next one.
                let room = self.next_record(start)?.unwrap_or(self.length) - start;
                if size == 0 || size > room {
                    size = room;
                }
            }
            let mut about = [0; 10];
            about.copy_from_slice(&head[4..14]);
            found.push(Found {
                at: at as u32,
                about,
                name,
                size: size as u32,
                full_size,
                checksum,
            });
            next = self.next_record(start + size)?;
        }
        Ok(found)
    }

    fn go(&mut self, at: u64) -> io::Result<()> {
        // Keeps what is buffered when the way is short, as it nearly always is.
        self.file.seek_relative(at as i64 - self.at as i64)?;
        self.at = at;
        Ok(())
    }

    fn read(&mut self, at: u64, buffer: &mut [u8]) -> io::Result<()> {
        self.go(at)?;
        self.file.read_exact(buffer)?;
        self.at += buffer.len() as u64;
        Ok(())
    }

    fn u32(&mut self, at: u64) -> io::Result<u32> {
        let mut bytes = [0; 4];
        self.read(at, &mut bytes)?;
        Ok(u32::from_le_bytes(bytes))
    }

    /// Whether an entry, the directory or the sizes after an entry begin here.
    fn is_record(&mut self, at: u64) -> io::Result<bool> {
        if at == self.length {
            return Ok(true);
        }
        Ok(at + 4 <= self.length && [ENTRY, LISTED, END, DESCRIPTOR].contains(&self.u32(at)?))
    }

    /// Where the next entry begins, or the directory; `None` when neither does.
    fn next_record(&mut self, from: u64) -> io::Result<Option<u64>> {
        use std::io::BufRead;
        if from + ENTRY_BYTES > self.length {
            return Ok(None);
        }
        self.go(from)?;
        let mut last = 0u32;
        loop {
            let buffer = self.file.fill_buf()?;
            if buffer.is_empty() {
                return Ok(None);
            }
            let found = buffer.iter().position(|byte| {
                last = last >> 8 | u32::from(*byte) << 24;
                last == ENTRY || last == LISTED
            });
            let read = found.map_or(buffer.len(), |index| index + 1);
            self.file.consume(read);
            self.at += read as u64;
            if found.is_some() {
                let at = self.at - 4;
                return Ok((at + ENTRY_BYTES <= self.length).then_some(at));
            }
        }
    }

    /// Size, whole size and checksum from the record between an entry's data
    /// and `end`, when it fits the data that lies before it.
    fn descriptor_before(&mut self, start: u64, end: u64) -> io::Result<Option<(u64, u32, u32)>> {
        for (length, signed) in [(16, true), (24, true), (12, false), (20, false)] {
            let Some(at) = end.checked_sub(length).filter(|at| *at >= start) else {
                continue;
            };
            let mut record = [0; 24];
            let record = &mut record[..length as usize];
            self.read(at, record)?;
            if signed && u32_at(record, 0) != DESCRIPTOR {
                continue;
            }
            let fields = &record[if signed { 4 } else { 0 }..];
            let (size, full_size) = if length >= 20 {
                (u64_at(fields, 4), u64_at(fields, 12))
            } else {
                (u64::from(u32_at(fields, 4)), u64::from(u32_at(fields, 8)))
            };
            if size == at - start {
                return Ok(Some((size, short(full_size), u32_at(fields, 0))));
            }
        }
        Ok(None)
    }
}

/// Whole and packed size from a ZIP64 extra field.
fn long_sizes(extra: &[u8]) -> Option<(u32, u64)> {
    let mut at = 0;
    while at + 4 <= extra.len() {
        if u16_at(extra, at) == 1 && at + 20 <= extra.len() {
            return Some((
                short(u64_at(extra, at + 4)),
                u64::from(short(u64_at(extra, at + 12))),
            ));
        }
        at += 4 + usize::from(u16_at(extra, at + 2));
    }
    None
}

fn short(size: u64) -> u32 {
    size.min(u64::from(LONG - 1)) as u32
}

fn u16_at(bytes: &[u8], at: usize) -> u16 {
    u16::from_le_bytes([bytes[at], bytes[at + 1]])
}

fn u32_at(bytes: &[u8], at: usize) -> u32 {
    u32::from_le_bytes([bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]])
}

fn u64_at(bytes: &[u8], at: usize) -> u64 {
    u64::from(u32_at(bytes, at)) | u64::from(u32_at(bytes, at + 4)) << 32
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::{engine::general_purpose::STANDARD, Engine};
    use std::io::{Cursor, Write};

    #[derive(serde::Deserialize)]
    struct Case {
        name: String,
        file: String,
        directory: Option<String>,
    }

    #[test]
    fn a_directory_is_made_again_as_the_engine_makes_it() {
        let cases: Vec<Case> =
            serde_json::from_str(include_str!("import_cases/zip_directory_cases.json")).unwrap();
        for Case {
            name,
            file,
            directory,
        } in cases
        {
            let file = STANDARD.decode(file).unwrap();
            let length = file.len() as u64;
            let made = rebuild_directory(Cursor::new(file), length).unwrap();
            assert_eq!(made.map(|made| STANDARD.encode(made)), directory, "{name}");
        }
    }

    #[test]
    fn a_cut_file_opens_with_the_entries_it_has() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("cut.zip");
        let mut writer = zip::ZipWriter::new(Cursor::new(Vec::new()));
        let deflated = zip::write::SimpleFileOptions::default();
        for name in ["一.txt", "b.txt", "c.txt"] {
            writer.start_file(name, deflated).unwrap();
            writer.write_all(name.repeat(500).as_bytes()).unwrap();
        }
        let whole = writer.finish().unwrap().into_inner();
        let cut = whole
            .windows(4)
            .position(|bytes| bytes == LISTED.to_le_bytes())
            .unwrap();
        std::fs::write(&path, &whole[..cut - 10]).unwrap();

        let mut archive = open_zip(&path).unwrap();
        assert_eq!(archive.len(), 3);
        let mut text = String::new();
        archive
            .by_name("一.txt")
            .unwrap()
            .read_to_string(&mut text)
            .unwrap();
        assert_eq!(text, "一.txt".repeat(500));
        assert!(archive
            .by_name("c.txt")
            .unwrap()
            .read_to_end(&mut Vec::new())
            .is_err());
        // The file is as it was.
        assert_eq!(std::fs::read(&path).unwrap(), &whole[..cut - 10]);

        std::fs::write(&path, b"PK\x03\x04 and nothing").unwrap();
        assert!(open_zip(&path).is_err());
    }
}
