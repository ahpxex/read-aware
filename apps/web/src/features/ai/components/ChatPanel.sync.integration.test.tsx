/**
 * A book's chat open on this device while another device's chat about the
 * same book reaches it through a sync: the scheduler and engine pull the
 * phone's messages from the relay's own router (`installRelay`), this
 * device's store applies them (`installSyncDevice`, with the conversation's
 * transcript answered from what it applied and what this device committed),
 * and the open panel reads its transcript again.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { getDefaultStore } from "jotai";
import { act } from "react";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { eventually } from "@tests/helpers/eventually";
import { installSyncDevice, type SyncDevice } from "@tests/helpers/sync-device";
import { installRelay, type Peer, type TestRelay } from "@tests/helpers/sync-relay";
import { getChatTransport, setChatTransport } from "../lib/chat-transport";
import type { ChatStreamChunk } from "../lib/chat-types";
import { askAiAdoptedIdAtom, askAiRequestAtom } from "../state/chat-intent";
import { ChatPanel } from "./ChatPanel";

const original = getChatTransport();
let app: AppDom;
let relay: TestRelay;
let device: SyncDevice;
let peer: Peer;

type Appended = { messageId: string; conversationId: string; role: "user" | "assistant"; seq: number; content: string };
type Commit = { conversationId: string; events: Array<{ type: string; payload: Record<string, unknown> }> };

/** What this device committed to the conversation, in order. */
let committed: Commit["events"];

/** The store's transcript: the appended messages it holds, less the removed ones, in `seq` order. */
function transcript(conversationId: string) {
  const events = [...device.applied, ...committed];
  const removed = new Set(
    events
      .filter((event) => event.type === "aiMessage.removed")
      .map((event) => (event.payload as { messageId: string }).messageId),
  );
  return events
    .filter((event) => event.type === "aiMessage.appended")
    .map((event) => event.payload as Appended)
    .filter((message) => message.conversationId === conversationId)
    .filter((message) => !removed.has(message.messageId))
    .map((message, order) => ({ message, order }))
    .sort((a, b) => a.message.seq - b.message.seq || a.order - b.order)
    .map(({ message }) => ({
      id: message.messageId,
      conversationId: message.conversationId,
      role: message.role,
      seq: message.seq,
      content: message.content,
      createdAt: "2026-12-21T21:00:00.000Z",
      attachmentsJson: null,
      partsJson: null,
      error: null,
      errorCode: null,
    }));
}

/** A message the phone's chat about Dune wrote. */
function fromThePhone(seq: number, role: "user" | "assistant", content: string) {
  return {
    id: `event-phone-chat-${seq}`,
    type: "aiMessage.appended",
    hlc: { wallMs: Date.parse("2026-12-21T21:00:00Z") + seq, counter: 0, deviceId: "device-phone" },
    payload: { messageId: `message-phone-${seq}`, conversationId: "book-dune", role, seq, content },
  };
}

beforeEach(async () => {
  app = await installAppDom();
  app.window.HTMLElement.prototype.scrollTo = () => {};
  getDefaultStore().set(askAiRequestAtom, null);
  getDefaultStore().set(askAiAdoptedIdAtom, null);
  relay = installRelay();
  device = await installSyncDevice(app.native);
  peer = await relay.peer("reader@example.com");
  await peer.publishKeys("correct horse battery");
  const here = await relay.peer("reader@example.com", "Reader's MacBook Pro");
  await device.signedInAs(peer, here.session);
  committed = [];
  app.native
    .answer("ai_chat_load", ({ conversationId }: { conversationId: string }) => transcript(conversationId))
    .answer("ai_chat_marks", [])
    .answer("ai_chat_commit", (args: Commit) => {
      committed.push(...args.events);
      return { appended: args.events.length, applied: args.events.length };
    })
    // What a pull re-reads besides the conversation: reading time, roamed preferences.
    .answer("reading_time_load", { totals: [], daily: [], hourly: [] })
    .answer("preferences_load_all", []);
  await device.boot();
});
// Whatever a failed test left behind, the page, the relay and the globals go back.
afterEach(async () => {
  setChatTransport(original);
  try {
    await device?.stop();
  } finally {
    try {
      await app.cleanup();
    } finally {
      relay.restore();
    }
  }
});

test("the phone's messages appear in the chat open here once a sync brings them", async () => {
  await app.render(<ChatPanel bookId="book-dune" bookTitle="Dune" />);
  await app.screen.findByRole("textbox", { name: "Message" });

  await peer.push([
    fromThePhone(0, "user", "Who are the Fremen?"),
    fromThePhone(1, "assistant", "The desert people of Arrakis."),
  ]);
  relay.ring();

  expect(await app.screen.findByText("Who are the Fremen?", undefined, { timeout: 5_000 })).toBeDefined();
  expect(app.screen.getByText("The desert people of Arrakis.")).toBeDefined();
});

test("the phone's messages arriving while a reply streams here wait for it, and both exchanges stay", async () => {
  let finish!: (text: string) => void;
  const reply = new Promise<string>((resolve) => (finish = resolve));
  setChatTransport({
    async *sendTurn() {
      yield { type: "text", text: await reply } satisfies ChatStreamChunk;
    },
  });
  await app.render(<ChatPanel bookId="book-dune" bookTitle="Dune" />);
  await app.user.type(await app.screen.findByRole("textbox", { name: "Message" }), "Who is Paul?{Enter}");
  await app.screen.findByText("Who is Paul?");

  // The phone's exchange lands while this one's reply is still on its way.
  const pulls = app.native.callsTo("apply_remote_events").length;
  await peer.push([
    fromThePhone(0, "user", "Who are the Fremen?"),
    fromThePhone(1, "assistant", "The desert people of Arrakis."),
  ]);
  relay.ring();
  await eventually(() => expect(app.native.callsTo("apply_remote_events").length).toBeGreaterThan(pulls));
  // The transcript is not swapped under the streaming reply.
  expect(app.screen.queryByText("Who are the Fremen?")).toBeNull();

  await act(async () => finish("The duke's son."));

  expect(await app.screen.findByText("The duke's son.")).toBeDefined();
  expect(await app.screen.findByText("Who are the Fremen?", undefined, { timeout: 5_000 })).toBeDefined();
  expect(app.screen.getByText("The desert people of Arrakis.")).toBeDefined();
  expect(app.screen.getByText("Who is Paul?")).toBeDefined();
  // Saving this exchange removed nothing the phone wrote.
  expect(committed.filter((event) => event.type === "aiMessage.removed")).toEqual([]);
});

test("a transcript that cannot be read again after a sync keeps what the chat shows", async () => {
  await peer.push([fromThePhone(0, "user", "Who are the Fremen?")]);
  relay.ring();
  await app.render(<ChatPanel bookId="book-dune" bookTitle="Dune" />);
  expect(await app.screen.findByText("Who are the Fremen?", undefined, { timeout: 5_000 })).toBeDefined();

  // The store is busy when the next pull asks the chat to read it again.
  app.native.fail("ai_chat_load", "db/locked", "database is locked");
  const pulls = app.native.callsTo("apply_remote_events").length;
  await peer.push([fromThePhone(1, "assistant", "The desert people of Arrakis.")]);
  relay.ring();
  await eventually(() => expect(app.native.callsTo("apply_remote_events").length).toBeGreaterThan(pulls));
  await eventually(() => expect(app.native.callsTo("ai_chat_load").length).toBeGreaterThan(1));

  expect(app.screen.getByText("Who are the Fremen?")).toBeDefined();
  expect(app.screen.queryByText("The desert people of Arrakis.")).toBeNull();
  expect(app.screen.getByRole("textbox", { name: "Message" })).toBeDefined();
});
