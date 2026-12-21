//! What the fuzz targets share: building the containers a book file is made
//! of (ZIP, Palm database, PNG) around fuzzed parts, a per-process scratch
//! file the store's path-based readers open, and the properties every
//! extractor's answer must have.
//!
//! The containers are built by hand rather than with a writer library: the
//! point is to be able to lie in them (sizes, checksums, offsets, counts) the
//! way a damaged or hostile file does.

pub mod deflate;
pub mod image_spec;
pub mod palm;
pub mod xml;
pub mod zip_spec;

use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::Duration;

use read_aware_store::metadata::{
    BookMetadata, DESCRIPTION_MAX_CHARS, LIST_ITEM_MAX_CHARS, LIST_MAX_ITEMS, TEXT_MAX_CHARS,
};

/// A directory of this process's own under the system temp dir: the store's
/// readers take paths, and parallel fuzzing jobs must not share files.
pub fn scratch_dir() -> &'static Path {
    static DIR: OnceLock<PathBuf> = OnceLock::new();
    DIR.get_or_init(|| {
        let dir = std::env::temp_dir()
            .join("read-aware-fuzz")
            .join(std::process::id().to_string());
        std::fs::create_dir_all(&dir).expect("create the fuzz scratch directory");
        dir
    })
}

/// Write `bytes` to the scratch file `name` (replacing it) and return its path.
pub fn scratch_file(name: &str, bytes: &[u8]) -> PathBuf {
    let path = scratch_dir().join(name);
    std::fs::write(&path, bytes).expect("write the fuzz scratch file");
    path
}

/// When `READ_AWARE_FUZZ_DUMP` names a directory, the file a target built from
/// its input is copied there: how a crash found on a structured input becomes
/// the concrete file a regression test replays (docs/development/testing.md).
pub fn dump_built(name: &str, bytes: &[u8]) {
    if let Some(dir) = std::env::var_os("READ_AWARE_FUZZ_DUMP") {
        let dir = PathBuf::from(dir);
        std::fs::create_dir_all(&dir).expect("create the dump directory");
        std::fs::write(dir.join(name), bytes).expect("write the dumped file");
    }
}

/// The first input byte chooses how the rest is read: even is a whole file
/// as it is (the seed corpora are real fixtures with a zero byte in front),
/// odd is a structured description of one.
pub enum Mode<'a> {
    Raw(&'a [u8]),
    Structured(&'a [u8]),
}

pub fn mode(data: &[u8]) -> Option<Mode<'_>> {
    let (first, rest) = data.split_first()?;
    Some(if first & 1 == 0 {
        Mode::Raw(rest)
    } else {
        Mode::Structured(rest)
    })
}

/// Most CPU time one extraction may take on a fuzz input. libFuzzer's own
/// `-timeout` catches a hang; this catches the slow-but-finishing input that
/// a shelf import would still stall on. CPU time, not the wall clock, so
/// other work on the machine does not count against the reader.
pub const SLOW: Duration = Duration::from_secs(5);

/// What reading one more mebibyte of a file may add to [`SLOW`]: a reader
/// that must go through the whole of a large file (an FB2 is one XML
/// document of up to 96 MiB) is linear in it, which this allows at the
/// pace of an instrumented build; a reader that is worse than linear still
/// runs past it.
pub const SLOW_PER_MIB: Duration = Duration::from_millis(250);

/// Run `f`, failing when it takes longer than [`SLOW`].
pub fn timed<T>(what: &str, f: impl FnOnce() -> T) -> T {
    timed_over(what, 0, f)
}

/// Run `f` over a file of `bytes`, failing when it takes longer than
/// [`SLOW`] plus [`SLOW_PER_MIB`] for each mebibyte of the file.
pub fn timed_over<T>(what: &str, bytes: usize, f: impl FnOnce() -> T) -> T {
    let limit = SLOW + SLOW_PER_MIB * u32::try_from(bytes >> 20).unwrap_or(u32::MAX);
    let started = cpu_time();
    let value = f();
    let took = cpu_time().saturating_sub(started);
    assert!(took <= limit, "{what} took {took:?} over {bytes} bytes");
    value
}

/// The CPU time this process has used, over all its threads.
fn cpu_time() -> Duration {
    let mut now = libc::timespec {
        tv_sec: 0,
        tv_nsec: 0,
    };
    // SAFETY: `now` is a valid timespec for the call to fill in.
    let status = unsafe { libc::clock_gettime(libc::CLOCK_PROCESS_CPUTIME_ID, &mut now) };
    assert_eq!(status, 0, "the process CPU clock is unreadable");
    Duration::new(now.tv_sec as u64, now.tv_nsec as u32)
}

fn chars(value: &str) -> usize {
    value.chars().count()
}

/// What an extractor answers, whatever the file: descriptive fields within
/// the bounds an event accepts, so a hostile file can at worst lose its
/// metadata, never fail its import (`storage::book_metadata` rejects an
/// oversized value and with it the whole `book.imported` commit).
pub fn check_metadata(metadata: &BookMetadata) {
    let fields = metadata.fields.to_fields();
    for (key, value) in &fields {
        let json = serde_json::to_string(value).unwrap();
        assert!(
            json.len() <= read_aware_store::storage::book_metadata::CORE_VALUE_MAX_BYTES,
            "field {key} serializes to {} bytes",
            json.len()
        );
        match value {
            serde_json::Value::String(text) => {
                let max = if key == "description" {
                    DESCRIPTION_MAX_CHARS
                } else {
                    TEXT_MAX_CHARS
                };
                assert!(chars(text) <= max, "{key} holds {} chars", chars(text));
            }
            serde_json::Value::Array(items) => {
                assert!(items.len() <= LIST_MAX_ITEMS, "{key} holds {}", items.len());
                for item in items {
                    if let Some(text) = item.as_str() {
                        assert!(chars(text) <= LIST_ITEM_MAX_CHARS);
                    }
                }
            }
            _ => {}
        }
    }
    if let Some(cover) = &metadata.cover {
        assert!(!cover.mime.is_empty(), "a cover without a media type");
    }
}

/// Run an extractor twice on the same file: the same answer both times. The
/// answers are compared by their debug form, which holds a NaN series index
/// equal to itself.
pub fn check_deterministic<T: std::fmt::Debug>(mut run: impl FnMut() -> T) -> T {
    let first = run();
    let second = run();
    assert_eq!(
        format!("{first:?}"),
        format!("{second:?}"),
        "two reads differ"
    );
    first
}
