# Reading AI Actions

Explain, define, translate and chapter summary are host-owned actions. They are
always offered; there is no switch per action. In the menu over selected words they
are ordinary items (`core:explainSelection`, `core:defineTerm`, `core:translate`,
`core:summarizeChapter`) that wait behind "More" until the reader moves them in
Settings → Customize → Selection menu. The command palette offers them under the
same names. All surfaces use the same execution path.

## Saved questions

The reader's own questions (`apps/web/src/domain/saved-questions.ts`) are one list, asked
as they were written: there are no placeholders in them. Each is a KV entry under
`read-aware-question.` and roams on its own, so questions written on two devices are both
kept. The name is optional; without one a question is called by how it begins. They are
written in Settings → AI → Saved questions, or kept under the question just asked in a
chat ("Keep for later"), which does not offer the app's own prompts.

Each is a menu item, `question:<id>`, on three surfaces of Settings → Customize:

- the selection menu, about the words selected, by the path of the actions above; the
  command palette offers them there too;
- the message field of the Agent page and that of a book's chats (`agentComposer`,
  `readerComposer`), beside the field or behind its "+", with the image button
  (`core:image`). Pressed, a question is sent at once with the passage, quote and images
  the draft carries, and words being typed stay for the next message. The "+" also leads
  to where questions are written, before there is one too.

Where an item stands is this device's; the questions follow the reader.

## How an action runs

Selection actions capture the active reader session and exact selection. A bounded
preview is not a complete selection: the host reads its versioned range, or rejects
unsupported/oversized input instead of silently explaining a prefix. Chapter
summary captures the extracted chapter index corresponding to the current source
href. The instruction asks the existing book Agent to read that chapter with its
normal tools, not to summarize only the viewport. Neither path creates a second
Agent or writes synthetic assistant messages.

Native clicks and palette commands open the book chat and wait for its existing
send handler to accept the prepared turn. Loading can wait; busy chat, cancellation,
a retired reader or a changed source/selection cannot start a late turn. After
acceptance the receipt says started, not completed inference. Normal chat
error/retry/stop semantics own the remainder. No new unbounded request queue.

An Agent already answering in this book receives the captured instruction and
context as its tool result, then answers in that same turn. It does not schedule a
recursive new turn into itself. A global Agent opens the active book chat and starts
the same host-owned action. Book threads cannot act on a different active book.

What the reader selected and where they are reading always goes to the model with a
question: the Agent cannot answer about a passage it does not have. On iPhone and
iPad the app says what is sent and to whom, and asks, before the first request to a
service.

Unit tests cover the actions and the surfaces that offer them; the desktop e2e suite
`agent` arranges one into the bar and runs it against a fake model, and `saved-questions`
keeps, writes, asks, arranges, changes and deletes the reader's own, across a restart too.
`sync` takes them between two devices, `message-field` measures the plate a message is
written on over a long conversation, and the phone suites open what is behind its "+".
