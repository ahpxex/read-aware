//! What ReadAware knows from reading along: the reader's profile, its
//! memories, its chapter summaries and the conversations with it.
use crate::chapters::Chapters;
use crate::commands::{find_book, heading, short_id};
use crate::library;
use crate::output::{block, count, day, plain, Output};
use read_aware_store::error::CommandError;
use read_aware_store::storage::{
    ai_chat_list_inner, ai_chat_load_inner, book_context_snapshot_inner,
    conversation_insights_snapshot_inner, list_books_inner, memory_page_read,
    profile_context_inner, AiChatSummary, AiMessage, DerivedStatus, LibraryBook, Memory,
};
use rusqlite::Connection;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::Path;
use std::process::ExitCode;

/// What the store takes in one memory query.
const SCOPES_AT_ONCE: usize = 16;
const PAGE: usize = 100;

/// The store refuses these reads while the app still owes the library a step
/// (an old profile to move, synced changes to apply), which only it can take.
fn after_the_app(error: CommandError) -> CommandError {
    if error.code == "memory/conflict" {
        CommandError::new(
            "memory/conflict",
            "ReadAware has not finished preparing this library. Open the app once, then try again.",
        )
    } else {
        error
    }
}

/// `profile`: what the reader (or ReadAware for them) wrote about their
/// reading, and what follows from its memories while it still does.
pub fn profile(dir: &Path, out: &Output) -> Result<ExitCode, CommandError> {
    let library = library::open(dir)?;
    let mut conn = library.db.0.lock()?;
    let snapshot = profile_context_inner(&mut conn).map_err(after_the_app)?;
    let (status, derived) = snapshot.derived_summary();
    let told = |text: Option<String>| text.filter(|text| !text.trim().is_empty());
    let (summary, derived) = (told(snapshot.profile.summary), told(derived));
    let value =
        json!({ "profile": { "summary": summary, "derived": derived, "derivedStatus": status } });
    out.emit(&value, || {
        if let Some(summary) = &summary {
            out.line(block(summary, ""));
        }
        if let Some(derived) = &derived {
            if summary.is_some() {
                out.line("");
            }
            out.line("Worked out from what ReadAware remembers:");
            out.line(block(derived, ""));
        }
        if status == DerivedStatus::Stale {
            out.line(
                "What ReadAware worked out from its memories is out of date; the app rewrites it.",
            );
        } else if summary.is_none() && derived.is_none() {
            out.line("ReadAware has no profile of the reader yet.");
        }
    });
    Ok(ExitCode::SUCCESS)
}

/// `memories list [--book ID] [--search TEXT]`: what is in use now, the
/// weightiest first within the reader, all books, and each book.
pub fn memories(
    dir: &Path,
    book: Option<&str>,
    search: Option<&str>,
    out: &Output,
) -> Result<ExitCode, CommandError> {
    let library = library::open(dir)?;
    let conn = library.db.0.lock()?;
    let read = conn.unchecked_transaction()?;
    let mut books = match book {
        Some(id) => vec![find_book(&read, id)?],
        None => list_books_inner(&read)?,
    };
    books.sort_by(|a, b| a.title.cmp(&b.title).then_with(|| a.id.cmp(&b.id)));
    let of_book = |book: &LibraryBook| format!("book:{}", book.id);
    let mut scopes: Vec<String> = if book.is_none() {
        vec!["user".into(), "global".into()]
    } else {
        Vec::new()
    };
    scopes.extend(books.iter().map(of_book));

    let mut by_scope: HashMap<String, Vec<Memory>> = HashMap::new();
    for scopes in scopes.chunks(SCOPES_AT_ONCE) {
        for memory in every_memory(&read, scopes, search)? {
            by_scope
                .entry(memory.scope.clone())
                .or_default()
                .push(memory);
        }
    }
    let titles: HashMap<String, &LibraryBook> =
        books.iter().map(|book| (of_book(book), book)).collect();
    let groups: Vec<(&String, Vec<Memory>)> = scopes
        .iter()
        .filter_map(|scope| Some((scope, by_scope.remove(scope)?)))
        .collect();

    let mut all = Vec::new();
    for (scope, memories) in &groups {
        for memory in memories {
            let mut value = serde_json::to_value(memory)?;
            value["bookTitle"] = json!(titles.get(*scope).map(|book| &book.title));
            all.push(value);
        }
    }
    let total = all.len();
    out.emit(&json!({ "memories": all }), || {
        for (scope, memories) in &groups {
            out.line(match (scope.as_str(), titles.get(*scope)) {
                ("user", _) => "About the reader".to_owned(),
                (_, Some(book)) => heading(book),
                _ => "Across books".to_owned(),
            });
            for memory in memories {
                let pinned = if memory.pinned { ", pinned" } else { "" };
                out.line(format_args!(
                    "  {}  {}{pinned}",
                    day(&memory.updated_at),
                    plain(&memory.kind)
                ));
                out.line(block(&memory.content, "    "));
            }
            out.line("");
        }
        out.line(if total == 1 {
            "1 memory".to_owned()
        } else {
            format!("{total} memories")
        });
    });
    Ok(ExitCode::SUCCESS)
}

fn every_memory(
    conn: &Connection,
    scopes: &[String],
    search: Option<&str>,
) -> Result<Vec<Memory>, CommandError> {
    let mut query = json!({ "scopes": scopes, "query": search.unwrap_or(""), "limit": PAGE });
    let mut memories = Vec::new();
    loop {
        let page = memory_page_read(conn, &query)?;
        memories.extend(page.items);
        let Some(next) = page.next_offset else {
            return Ok(memories);
        };
        query["offset"] = json!(next);
        query["expectedRevision"] = json!(page.revision);
    }
}

/// `books summaries <id>`: what ReadAware wrote of each chapter it has read
/// along with the reader.
pub fn summaries(dir: &Path, id: &str, out: &Output) -> Result<ExitCode, CommandError> {
    let library = library::open(dir)?;
    let mut conn = library.db.0.lock()?;
    let book = find_book(&conn, id)?;
    let snapshot =
        book_context_snapshot_inner(&mut conn, &library.dir, &book.id).map_err(after_the_app)?;
    let chapters = Chapters::of(&library.dir, &conn, &book.id);
    let mut summaries = Vec::new();
    for digest in snapshot["digests"].as_array().into_iter().flatten() {
        let parsed = |field: &str| -> Result<Value, CommandError> {
            Ok(serde_json::from_str(
                digest[field].as_str().unwrap_or("[]"),
            )?)
        };
        summaries.push(json!({
            "chapter": digest["index"].as_i64().map(|index| index + 1),
            "chapterIndex": digest["index"],
            "chapterHref": digest["href"],
            "chapterTitle": chapters.title(digest["href"].as_str()),
            "summary": digest["summary"],
            "characters": parsed("characters")?,
            "relations": parsed("relations")?,
        }));
    }
    let value = json!({ "bookId": book.id, "bookTitle": book.title, "summaries": summaries });
    out.emit(&value, || {
        out.line(heading(&book));
        for summary in &summaries {
            let number = &summary["chapter"];
            let title = summary["chapterTitle"].as_str().map(plain);
            out.line(format_args!(
                "\n  {number}. {}",
                title.as_deref().unwrap_or("(untitled)")
            ));
            out.line(block(summary["summary"].as_str().unwrap_or_default(), "  "));
        }
        out.line(format_args!(
            "\n{} summarized",
            count(summaries.len(), "chapter")
        ));
    });
    Ok(ExitCode::SUCCESS)
}

/// `chats list`: every conversation with something in it, the latest first.
pub fn chats(dir: &Path, out: &Output) -> Result<ExitCode, CommandError> {
    let library = library::open(dir)?;
    let conn = library.db.0.lock()?;
    let read = conn.unchecked_transaction()?;
    let chats = ai_chat_list_inner(&read)?;
    let shelf = list_books_inner(&read)?;
    let book_of = |chat: &AiChatSummary| shelf.iter().find(|book| book.id == chat.id);
    let mut all = Vec::new();
    for chat in &chats {
        let mut value = serde_json::to_value(chat)?;
        value["bookTitle"] = json!(book_of(chat).map(|book| &book.title));
        all.push(value);
    }
    out.emit(&json!({ "chats": all }), || {
        for chat in &chats {
            let (id, about) = match book_of(chat) {
                Some(book) => (short_id(&chat.id), heading(book)),
                None => (plain(&chat.id), first_words(chat)),
            };
            out.line(format_args!(
                "{id}  {}  {about}  [{}]",
                day(&chat.updated_at),
                count(chat.message_count.max(0) as usize, "message")
            ));
        }
        out.line(count(chats.len(), "conversation"));
    });
    Ok(ExitCode::SUCCESS)
}

/// A conversation by its name, or how it began.
fn first_words(chat: &AiChatSummary) -> String {
    let text = chat.title.as_deref().or(chat.preview.as_deref());
    let line = text.unwrap_or_default().trim().lines().next();
    plain(
        line.unwrap_or_default()
            .chars()
            .take(80)
            .collect::<String>(),
    )
}

/// `chats show <id>`: what was said, with the passages asked about and
/// ReadAware's own summary of a long conversation. Answers that failed are not
/// part of it.
pub fn chat(dir: &Path, id: &str, out: &Output) -> Result<ExitCode, CommandError> {
    let library = library::open(dir)?;
    let mut conn = library.db.0.lock()?;
    let chat = find_chat(ai_chat_list_inner(&conn)?, id)?;
    let shelf = list_books_inner(&conn)?;
    let book = shelf.into_iter().find(|book| book.id == chat.id);
    let summary = rolling_summary(&mut conn, &chat.id, book.is_some())?;
    let mut messages = ai_chat_load_inner(&conn, &chat.id)?;
    messages.retain(|message| message.error.is_none());

    let mut said = Vec::new();
    for message in &messages {
        said.push(json!({
            "id": message.id,
            "role": message.role,
            "createdAt": message.created_at,
            "content": message.content,
            "quotes": quotes(message)?,
        }));
    }
    let value = json!({
        "chat": {
            "id": chat.id,
            "title": chat.title,
            "bookTitle": book.as_ref().map(|book| &book.title),
            "updatedAt": chat.updated_at,
            "summary": summary,
        },
        "messages": said,
    });
    out.emit(&value, || {
        out.line(match &book {
            Some(book) => heading(book),
            None => first_words(&chat),
        });
        if let Some(summary) = summary.as_str() {
            out.line("\nIn short");
            out.line(block(summary, "  "));
        }
        for message in &said {
            let speaker = match message["role"].as_str() {
                Some("user") => "Reader",
                _ => "ReadAware",
            };
            let at = message["createdAt"].as_str().unwrap_or_default();
            out.line(format_args!("\n{speaker}  {}", day(at)));
            for quote in message["quotes"].as_array().into_iter().flatten() {
                out.line(block(quote.as_str().unwrap_or_default(), "  > "));
            }
            out.line(block(message["content"].as_str().unwrap_or_default(), "  "));
        }
    });
    Ok(ExitCode::SUCCESS)
}

/// ReadAware's own summary of a conversation that outgrew its context. A book
/// that has left the shelf takes its summary along; what was said stays.
fn rolling_summary(
    conn: &mut Connection,
    id: &str,
    of_a_book: bool,
) -> Result<Value, CommandError> {
    let kind = if of_a_book {
        "book"
    } else if id == "__global__" || id.starts_with("thread-") {
        "global"
    } else {
        return Ok(Value::Null);
    };
    let snapshot = conversation_insights_snapshot_inner(conn, json!({ "kind": kind, "id": id }))
        .map_err(after_the_app)?;
    Ok(serde_json::to_value(snapshot)?["summary"].take())
}

/// The passages (of the book, or of an earlier answer) a message is about.
fn quotes(message: &AiMessage) -> Result<Vec<String>, CommandError> {
    let Some(attachments) = &message.attachments_json else {
        return Ok(Vec::new());
    };
    let attachments: Value = serde_json::from_str(attachments)?;
    Ok(attachments
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|attachment| Some(attachment["text"].as_str()?.to_owned()))
        .collect())
}

/// The conversation with this id, or the only one whose id starts with it.
fn find_chat(chats: Vec<AiChatSummary>, id: &str) -> Result<AiChatSummary, CommandError> {
    let (exact, others): (Vec<_>, Vec<_>) = chats.into_iter().partition(|chat| chat.id == id);
    let mut matches: Vec<AiChatSummary> = if exact.is_empty() {
        others
            .into_iter()
            .filter(|chat| chat.id.starts_with(id))
            .collect()
    } else {
        exact
    };
    match matches.len() {
        1 => Ok(matches.remove(0)),
        0 => Err(CommandError::new(
            "ui/invalid-target",
            format!("No conversation with id {id}"),
        )),
        several => Err(CommandError::new(
            "library/invalid-query",
            format!("{several} conversations start with {id}; give more of the id"),
        )),
    }
}
