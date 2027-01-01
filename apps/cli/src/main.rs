//! `ra` — headless ReadAware without the agent.
//!
//! Reads and writes the desktop app's library and imports books, through the
//! same store the app runs (`read-aware-store`): the same schema, event log,
//! projections and import pipeline. It works whether or not the app is
//! running; a running app notices its writes and refreshes.
mod chapters;
mod commands;
mod companion;
mod library;
mod notes;
mod output;
mod text;

use clap::{Parser, Subcommand};
use std::path::PathBuf;
use std::process::ExitCode;

#[derive(Parser)]
#[command(
    name = "ra",
    version = env!("READAWARE_VERSION"),
    about = "Headless ReadAware: read the library, the text of its books, the notes made in them and what ReadAware knows of the reader; import books and export their files"
)]
struct Cli {
    /// Library directory (default: the desktop app's, or $READAWARE_DATA_DIR)
    #[arg(long, global = true, value_name = "PATH", conflicts_with = "dev")]
    data_dir: Option<PathBuf>,
    /// Use the development build's library
    #[arg(long, global = true)]
    dev: bool,
    /// Print machine-readable JSON instead of text
    #[arg(long, global = true)]
    json: bool,
    /// Log diagnostics to stderr (-vv for more)
    #[arg(short, long, global = true, action = clap::ArgAction::Count)]
    verbose: u8,
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// Books on the shelf
    #[command(subcommand)]
    Books(BooksCommand),
    /// Highlights and notes, grouped by book
    #[command(subcommand)]
    Notes(NotesCommand),
    /// What ReadAware knows of the reader
    Profile,
    /// What ReadAware remembers, about the reader and about each book
    #[command(subcommand)]
    Memories(MemoriesCommand),
    /// Conversations with ReadAware
    #[command(subcommand)]
    Chats(ChatsCommand),
    /// Import book files into the library
    Import {
        /// Book files (EPUB, PDF, MOBI/AZW3, FB2, CBZ/CBR/CB7/CBT, TXT, HTML, Markdown, DOCX, ODT, RTF)
        #[arg(required = true, value_name = "FILE")]
        files: Vec<PathBuf>,
    },
    /// Write everything into one ZIP: plain JSON, and the books' original files
    ///
    /// The records of books, notes, reading time, conversations, memories,
    /// settings and plugins, for use in other programs. Passwords and keys are
    /// left out. It is not a backup: nothing imports it back.
    Export {
        /// The file to write; one that exists is never replaced
        /// (default: "ReadAware data <today>.zip" in the current folder)
        #[arg(value_name = "FILE")]
        to: Option<PathBuf>,
        /// Leave out the files of books, covers, fonts and plugins
        #[arg(long)]
        records_only: bool,
    },
    /// Create a new, empty library in the library directory
    Init,
}

#[derive(Subcommand)]
enum BooksCommand {
    /// List every book
    List,
    /// Show one book by id (or a unique id prefix)
    Show { id: String },
    /// The chapter summaries ReadAware wrote while the book was read
    Summaries { id: String },
    /// List a book's chapters, with their numbers and lengths
    ///
    /// ra reads the text ReadAware prepared when the book was opened in the
    /// app. A book without it is reported as an error, never as empty.
    Toc {
        /// Book id (or unique id prefix)
        id: String,
    },
    /// Read the text of one chapter, a stretch at a time
    Read {
        /// Book id (or unique id prefix)
        id: String,
        /// The chapter's number in `books toc`
        #[arg(value_parser = clap::value_parser!(u32).range(1..))]
        chapter: u32,
        /// Where to start, in UTF-16 units from the chapter's beginning
        #[arg(long, value_name = "N", default_value_t = 0)]
        offset: u64,
        /// The most to print, in UTF-16 units; it ends with a sentence where it can
        #[arg(long, value_name = "N", default_value_t = 8_000,
              value_parser = clap::value_parser!(u64).range(1..=1_000_000))]
        limit: u64,
        /// Refuse a chapter the reader has not finished
        #[arg(long)]
        so_far: bool,
    },
    /// Search the text of one book, or of every book whose text is prepared
    ///
    /// Upper and lower case make no difference; where TEXT has capitals, the
    /// passages written just so come first. When the whole of it is nowhere,
    /// chapters with at least half its words are listed instead.
    /// The report says which books could not be searched.
    Search {
        /// Words to find; quote several
        text: String,
        /// Only this book (id or unique id prefix)
        #[arg(long, value_name = "ID")]
        book: Option<String>,
        /// Only up to this chapter of the book, itself included
        #[arg(long, value_name = "CHAPTER", requires = "book", conflicts_with = "so_far",
              value_parser = clap::value_parser!(u32).range(1..))]
        through: Option<u32>,
        /// Only the chapters the reader has finished, in each book
        #[arg(long)]
        so_far: bool,
        /// The most passages to list
        #[arg(long, value_name = "N", default_value_t = 16,
              value_parser = clap::value_parser!(u16).range(1..=100))]
        limit: u16,
    },
    /// Copy books' original files out of the library, named "Title - Author.ext"
    ///
    /// Files already in the folder are never replaced: a name that is taken
    /// gets " (2)", " (3)"… instead.
    Export {
        /// Book ids (or unique id prefixes)
        #[arg(
            value_name = "ID",
            required_unless_present = "all",
            conflicts_with = "all"
        )]
        ids: Vec<String>,
        /// Export every book whose file is on this device
        #[arg(long)]
        all: bool,
        /// Folder to write into (created if missing; default: the current folder)
        #[arg(long, value_name = "DIR", default_value = ".")]
        to: PathBuf,
    },
}

#[derive(Subcommand)]
enum NotesCommand {
    /// List highlights and notes, by book and in the order they were made
    List {
        /// Only this book (id or unique id prefix)
        #[arg(long, value_name = "ID")]
        book: Option<String>,
        /// Only this kind (repeatable; default: highlights and notes)
        #[arg(long, value_name = "KIND", value_enum)]
        kind: Vec<notes::Kind>,
        /// Only those with these words, in the passage or in the note
        #[arg(long, value_name = "TEXT")]
        search: Option<String>,
    },
}

#[derive(Subcommand)]
enum MemoriesCommand {
    /// List what is remembered: about the reader, across books, and by book
    List {
        /// Only this book (id or unique id prefix)
        #[arg(long, value_name = "ID")]
        book: Option<String>,
        /// Only those with these words
        #[arg(long, value_name = "TEXT")]
        search: Option<String>,
    },
}

#[derive(Subcommand)]
enum ChatsCommand {
    /// List conversations, the latest first
    List,
    /// Show one conversation; a book's has the book's id
    Show { id: String },
}

fn main() -> ExitCode {
    let cli = Cli::parse();
    output::init_logging(cli.verbose);
    let out = output::Output::new(cli.json);
    let dir = match library::resolve_dir(cli.data_dir.as_deref(), cli.dev) {
        Ok(dir) => dir,
        Err(error) => {
            let code = out.fail(&error);
            return out.finish(code);
        }
    };
    let result = match cli.command {
        Command::Books(BooksCommand::List) => commands::books_list(&dir, &out),
        Command::Books(BooksCommand::Show { id }) => commands::books_show(&dir, &id, &out),
        Command::Books(BooksCommand::Export { ids, all, to }) => {
            commands::books_export(&dir, &ids, all, &to, &out)
        }
        Command::Books(BooksCommand::Summaries { id }) => companion::summaries(&dir, &id, &out),
        Command::Books(BooksCommand::Toc { id }) => text::toc(&dir, &id, &out),
        Command::Books(BooksCommand::Read {
            id,
            chapter,
            offset,
            limit,
            so_far,
        }) => text::read(
            &dir,
            &id,
            chapter,
            offset..offset.saturating_add(limit),
            so_far,
            &out,
        ),
        Command::Books(BooksCommand::Search {
            text,
            book,
            through,
            so_far,
            limit,
        }) => {
            let reach = match (through, so_far) {
                (Some(chapter), _) => text::Reach::Through(chapter),
                (None, true) => text::Reach::SoFar,
                (None, false) => text::Reach::Whole,
            };
            text::search(&dir, &text, book.as_deref(), reach, limit.into(), &out)
        }
        Command::Notes(NotesCommand::List { book, kind, search }) => {
            notes::list(&dir, book.as_deref(), &kind, search.as_deref(), &out)
        }
        Command::Profile => companion::profile(&dir, &out),
        Command::Memories(MemoriesCommand::List { book, search }) => {
            companion::memories(&dir, book.as_deref(), search.as_deref(), &out)
        }
        Command::Chats(ChatsCommand::List) => companion::chats(&dir, &out),
        Command::Chats(ChatsCommand::Show { id }) => companion::chat(&dir, &id, &out),
        Command::Import { files } => commands::import(&dir, &files, &out),
        Command::Export { to, records_only } => {
            commands::export(&dir, to.as_deref(), !records_only, &out)
        }
        Command::Init => commands::init(&dir, &out),
    };
    let code = match result {
        Ok(code) => code,
        Err(error) => out.fail(&error),
    };
    out.finish(code)
}
