//! What the CLI prints: text for people on stdout, diagnostics on stderr, or
//! one JSON document on stdout with `--json`.
use read_aware_store::error::CommandError;
use std::cell::RefCell;
use std::io::{ErrorKind, Write};
use std::path::Path;
use std::process::ExitCode;

/// Text safe to print to a terminal. Book titles, authors and file names come
/// from untrusted files; a control character in one (an ANSI escape sequence)
/// would otherwise drive the terminal. JSON output is escaped by serde.
pub fn plain(value: impl std::fmt::Display) -> String {
    value
        .to_string()
        .chars()
        .map(|c| {
            if c.is_control() {
                char::REPLACEMENT_CHARACTER
            } else {
                c
            }
        })
        .collect()
}

/// Text of several lines as a person wrote it, each line safe to print and
/// set in by `indent`.
pub fn block(value: &str, indent: &str) -> String {
    value
        .trim()
        .lines()
        .map(|line| {
            format!("{indent}{}", plain(line.replace('\t', "    ")))
                .trim_end()
                .to_owned()
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// The day of a stored UTC timestamp.
pub fn day(timestamp: &str) -> String {
    plain(timestamp.get(..10).unwrap_or(timestamp))
}

/// "1 note", "2 notes".
pub fn count(number: usize, noun: &str) -> String {
    format!("{number} {noun}{}", if number == 1 { "" } else { "s" })
}

/// A path as JSON text. File names need not be Unicode (Linux allows any
/// bytes, Windows unpaired surrogates) while JSON is: what cannot be written
/// shows as U+FFFD, and the rest of the report still arrives.
pub fn json_path(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

/// Everything the CLI prints goes through here, never `println!`: that panics
/// when the reader of the output is gone (`ra books list | head -1`).
pub struct Output {
    json: bool,
    /// The first write to stdout that failed; nothing is written after it.
    broken: RefCell<Option<std::io::Error>>,
}

impl Output {
    pub fn new(json: bool) -> Self {
        Self {
            json,
            broken: RefCell::new(None),
        }
    }

    pub fn json(&self) -> bool {
        self.json
    }

    /// One line on stdout.
    pub fn line(&self, line: impl std::fmt::Display) {
        let mut broken = self.broken.borrow_mut();
        if broken.is_none() {
            *broken = writeln!(std::io::stdout().lock(), "{line}").err();
        }
    }

    /// One line on stderr: a failure of one item of a batch.
    pub fn problem(&self, line: impl std::fmt::Display) {
        write_stderr(line);
    }

    /// One JSON document on stdout.
    pub fn document(&self, value: &serde_json::Value) {
        self.line(serde_json::to_string_pretty(value).expect("JSON values always serialize"));
    }

    /// Print `value` as JSON (with `--json`) or run `text` to print it for people.
    pub fn emit(&self, value: &serde_json::Value, text: impl FnOnce()) {
        if self.json {
            self.document(value);
        } else {
            text();
        }
    }

    /// Report a failure (its stable code and message) and exit with 1.
    pub fn fail(&self, error: &CommandError) -> ExitCode {
        self.fail_with(error, serde_json::Map::new())
    }

    /// `fail` with more fields in the JSON error, for what its code alone does
    /// not tell a program.
    pub fn fail_with(
        &self,
        error: &CommandError,
        details: serde_json::Map<String, serde_json::Value>,
    ) -> ExitCode {
        if self.json {
            let mut report = serde_json::json!({ "code": error.code, "message": error.message });
            for (field, value) in details {
                report[field] = value;
            }
            self.line(serde_json::json!({ "error": report }));
        } else {
            self.problem(format_args!("ra: {}", plain(&error.message)));
        }
        ExitCode::FAILURE
    }

    /// The exit code once everything is written. A reader that closed the pipe
    /// had what it wanted, so the command's own result stands; output lost any
    /// other way (a full disk) is a failure.
    pub fn finish(self, code: ExitCode) -> ExitCode {
        let flushed = std::io::stdout().flush().err();
        match self.broken.into_inner().or(flushed) {
            Some(error) if error.kind() != ErrorKind::BrokenPipe => {
                write_stderr(format_args!("ra: cannot write the output: {error}"));
                ExitCode::FAILURE
            }
            _ => code,
        }
    }
}

fn write_stderr(line: impl std::fmt::Display) {
    // Nowhere is left to report that stderr itself is closed or full.
    let _ = writeln!(std::io::stderr().lock(), "{line}");
}

struct StderrLogger {
    level: log::LevelFilter,
}

impl log::Log for StderrLogger {
    fn enabled(&self, metadata: &log::Metadata) -> bool {
        metadata.level() <= self.level
    }
    fn log(&self, record: &log::Record) {
        if self.enabled(record.metadata()) {
            write_stderr(format_args!(
                "[{}] {}",
                record.level(),
                plain(record.args())
            ));
        }
    }
    fn flush(&self) {}
}

/// Warnings always reach stderr; `-v` adds the store's info lines, `-vv` debug.
pub fn init_logging(verbose: u8) {
    let level = match verbose {
        0 => log::LevelFilter::Warn,
        1 => log::LevelFilter::Info,
        _ => log::LevelFilter::Debug,
    };
    let logger = Box::leak(Box::new(StderrLogger { level }));
    if log::set_logger(logger).is_ok() {
        log::set_max_level(level);
    }
}
