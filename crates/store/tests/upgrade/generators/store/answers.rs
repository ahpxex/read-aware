// Answers that name their question, and the day a book was finished (v0.8.0
// on). Included by the entry files after `common.rs`.

const NAMED_ASK: &str = "msg-0401";
const NAMED_ANSWER: &str = "msg-0402";

fn write_answers(g: &mut Gen, s: &Shelf) {
    // A conversation of its own: a save presents the whole transcript.
    let river = s.river.as_str();
    let mut events = Vec::new();
    for (event_type, origin, payload) in [
        (
            "aiConversation.started",
            "user",
            json!({"conversationId": river, "bookId": river}),
        ),
        (
            "aiMessage.appended",
            "user",
            json!({"messageId": NAMED_ASK, "conversationId": river, "role": "user", "seq": 0,
                "content": "Where does the river begin?"}),
        ),
        (
            "aiMessage.appended",
            "agent",
            json!({"messageId": NAMED_ANSWER, "conversationId": river, "role": "assistant", "seq": 1,
                "content": "In the hills.", "questionId": NAMED_ASK}),
        ),
    ] {
        let created_at = Some(apply::iso_from_millis(g.last_hlc.0.max(now_ms())));
        events.push(g.event(event_type, origin, payload, created_at));
    }
    let presentation: Vec<AiMessagePresentation> = [NAMED_ASK, NAMED_ANSWER]
        .iter()
        .enumerate()
        .map(|(seq, id)| AiMessagePresentation {
            id: id.to_string(),
            seq: seq as i64,
            parts_json: None,
        })
        .collect();
    ai_chat_commit_inner(&mut g.conn, river, &events, &presentation, &[]).unwrap();
}

fn read_answers(g: &mut Gen, manifest: &mut Map<String, Value>) {
    let answered: Map<String, Value> = ai_chat_load_all_inner(&g.conn)
        .unwrap()
        .into_iter()
        .filter_map(|message| Some((message.id, Value::String(message.question_id?))))
        .collect();
    assert_eq!(answered.len(), 1, "the answer names its question");
    manifest.insert("answeredQuestions".into(), Value::Object(answered));
    let finished: Map<String, Value> = list_books_inner(&g.conn)
        .unwrap()
        .into_iter()
        .filter_map(|book| Some((book.id, Value::String(book.finished_at?))))
        .collect();
    assert!(!finished.is_empty(), "a finished book keeps its day");
    manifest.insert("finishedDays".into(), Value::Object(finished));
}
