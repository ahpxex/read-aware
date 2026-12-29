import type { Database } from "bun:sqlite";
import { SHOTS_ENV } from "./pictures";

/**
 * Puts conversations on the Agent page of a library no app has open, in the
 * tables the chat keeps them in: the first held just now, each other a day
 * before the last. Where pictures are taken the days are always the same ones.
 */
export function addConversations(db: Database, titles: readonly string[]): void {
  const last = process.env[SHOTS_ENV] ? Date.UTC(2026, 0, 5, 12) : Date.now();
  titles.forEach((title, days) => {
    const id = `thread-${crypto.randomUUID()}`;
    const at = new Date(last - days * 86_400_000).toISOString();
    db.run("INSERT INTO ai_conversations (id, title, created_at, updated_at) VALUES (?1, ?2, ?3, ?3)", [id, title, at]);
    const messages = [`Tell me: ${title}`, "Gladly."];
    messages.forEach((content, seq) =>
      db.run(
        "INSERT INTO ai_messages (id, conversation_id, role, seq, content, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        [crypto.randomUUID(), id, seq === 0 ? "user" : "assistant", seq, content, at],
      ),
    );
  });
}
