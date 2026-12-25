// Questions about a book, marks on answers, and a removed book kept (v0.7.2
// on). Included by the entry files after `common.rs`.

const KEPT_ASK: &str = "msg-0301";
const KEPT_ANSWER: &str = "msg-0302";
const KEPT_REPLY: &str = "msg-0303";

fn write_questions(g: &mut Gen, s: &Shelf) {
    let tales = s.tales.as_str();
    let at = |g: &Gen| Some(apply::iso_from_millis(g.last_hlc.0.max(now_ms())));
    // A question without a passage keeps the chapter it was asked in; the next
    // one quotes words of the answer (`saveConversation`).
    let answer = "The clockmaker measures his days by what he repairs.";
    let mut events = Vec::new();
    for (event_type, origin, payload) in [
        (
            "aiConversation.started",
            "user",
            json!({"conversationId": tales, "bookId": tales}),
        ),
        (
            "aiMessage.appended",
            "user",
            json!({"messageId": KEPT_ASK, "conversationId": tales, "role": "user", "seq": 0,
                "content": "How does the clockmaker see time?", "chapterHref": "txt:3"}),
        ),
        (
            "aiMessage.appended",
            "agent",
            json!({"messageId": KEPT_ANSWER, "conversationId": tales, "role": "assistant", "seq": 1,
                "content": answer}),
        ),
        (
            "aiMessage.appended",
            "user",
            json!({"messageId": KEPT_REPLY, "conversationId": tales, "role": "user", "seq": 2,
                "content": "Which repairs?", "chapterHref": "txt:3",
                "attachments": [{"attachmentId": "msg-0303-att-0", "kind": "quote",
                    "text": "what he repairs", "messageId": KEPT_ANSWER}]}),
        ),
    ] {
        let created_at = at(g);
        events.push(g.event(event_type, origin, payload, created_at));
    }
    let presentation: Vec<AiMessagePresentation> = [KEPT_ASK, KEPT_ANSWER, KEPT_REPLY]
        .iter()
        .enumerate()
        .map(|(seq, id)| AiMessagePresentation {
            id: id.to_string(),
            seq: seq as i64,
            parts_json: None,
        })
        .collect();
    ai_chat_commit_inner(&mut g.conn, tales, &events, &presentation, &[]).unwrap();

    // The reader's marks on that answer: one kept, one restyled, one taken back.
    let mark = |id: &str, quote: &str, color: &str| {
        let start = answer.find(quote).unwrap();
        json!({"markId": id, "conversationId": tales, "messageId": KEPT_ANSWER, "quote": quote,
            "prefix": answer[..start], "suffix": answer[start + quote.len()..], "start": start,
            "color": color})
    };
    let target =
        |id: &str| json!({"markId": id, "conversationId": tales, "messageId": KEPT_ANSWER});
    let mut restyled = target("mark-0002");
    restyled["color"] = json!("green");
    restyled["style"] = json!("underline");
    g.commit(vec![
        (
            "aiMessage.marked",
            "user",
            mark("mark-0001", "clockmaker", "yellow"),
        ),
        (
            "aiMessage.marked",
            "user",
            mark("mark-0002", "what he repairs", "blue"),
        ),
        ("aiMessage.markChanged", "user", restyled),
        (
            "aiMessage.marked",
            "user",
            mark("mark-0003", "his days", "pink"),
        ),
        ("aiMessage.unmarked", "user", target("mark-0003")),
    ]);

    // Removed on the shelf while its files are still held, then kept
    // (`library_restore_book`): everything the book held comes back with it.
    let river = s.river.as_str();
    g.commit(vec![("book.removed", "user", json!({"bookId": river}))]);
    let created_at = at(g);
    let kept = g.event(
        "book.restored",
        "user",
        json!({"bookId": river}),
        created_at,
    );
    let receipt = restore_book(&mut g.conn, &g.data_dir, river, &kept).unwrap();
    assert!(receipt.restored, "the removed book is kept");
}

fn read_questions(g: &mut Gen, s: &Shelf, manifest: &mut Map<String, Value>) {
    let mut chapters = Map::new();
    for message in ai_chat_load_all_inner(&g.conn).unwrap() {
        if let Some(chapter) = message.chapter_href {
            chapters.insert(message.id, Value::String(chapter));
        }
    }
    assert_eq!(chapters.len(), 2, "both questions keep their chapter");
    manifest.insert("questionChapters".into(), Value::Object(chapters));
    let marks: Map<String, Value> = ai_chat_marks_inner(&g.conn, &s.tales)
        .unwrap()
        .into_iter()
        .map(|mark| (mark.id.clone(), serde_json::to_value(&mark).unwrap()))
        .collect();
    assert_eq!(marks.len(), 2, "the mark taken back is gone");
    manifest.insert("answerMarks".into(), Value::Object(marks));
}
