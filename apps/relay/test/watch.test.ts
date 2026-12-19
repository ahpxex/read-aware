/**
 * The change doorbell's socket. A browser WebSocket cannot send an
 * Authorization header, so the socket URL carries a credential — and URLs end
 * up in access logs. The long-lived session therefore never rides there: the
 * client trades it for a one-shot, 60-second watch ticket over an ordinary
 * bearer POST, and only that ticket opens the socket.
 */
import { describe, expect, test } from "bun:test";
import { get, login, makeRelay, post } from "./harness";

type Handle = (req: Request) => Promise<Response>;

const TICKET_TTL_MS = 60_000;

async function mintTicket(handle: Handle, session: string): Promise<string> {
  const minted = await handle(post("/v1/events/watch-ticket", {}, session));
  expect(minted.status).toBe(200);
  const { ticket } = (await minted.json()) as { ticket: string };
  expect(ticket.length).toBeGreaterThan(20);
  return ticket;
}

const watch = (query: string, session?: string) => get(`/v1/events/watch${query}`, session);

describe("the doorbell socket's watch ticket", () => {
  test("minting a ticket requires a session", async () => {
    const { handle } = makeRelay();
    expect((await handle(post("/v1/events/watch-ticket", {}))).status).toBe(401);
    expect((await handle(post("/v1/events/watch-ticket", {}, "not-a-session"))).status).toBe(401);
  });

  test("a ticket opens its own account's doorbell once and is then spent", async () => {
    const relay = makeRelay();
    const reader = await login(relay.handle, "reader@example.com");
    const other = await login(relay.handle, "other@example.com");
    const ticket = await mintTicket(relay.handle, reader.session);
    // No Authorization header: the ticket alone carries the account.
    expect((await relay.handle(watch(`?ticket=${encodeURIComponent(ticket)}`))).status).toBe(200);
    expect(relay.watchOpens).toEqual([reader.accountId]);
    expect((await relay.handle(watch(`?ticket=${encodeURIComponent(ticket)}`))).status).toBe(401);
    expect(relay.watchOpens).toEqual([reader.accountId]);
    // Every reconnect mints afresh, and a ticket never crosses accounts.
    const otherTicket = await mintTicket(relay.handle, other.session);
    expect((await relay.handle(watch(`?ticket=${encodeURIComponent(otherTicket)}`))).status).toBe(200);
    expect(relay.watchOpens).toEqual([reader.accountId, other.accountId]);
  });

  test("a ticket expires after its 60-second lifetime", async () => {
    const relay = makeRelay();
    const { session, accountId } = await login(relay.handle, "reader@example.com");
    const timely = await mintTicket(relay.handle, session);
    relay.advance(TICKET_TTL_MS - 1_000);
    expect((await relay.handle(watch(`?ticket=${encodeURIComponent(timely)}`))).status).toBe(200);
    const late = await mintTicket(relay.handle, session);
    relay.advance(TICKET_TTL_MS);
    expect((await relay.handle(watch(`?ticket=${encodeURIComponent(late)}`))).status).toBe(401);
    expect(relay.watchOpens).toEqual([accountId]);
  });

  test("the session never opens the socket, in the URL or in a header", async () => {
    const relay = makeRelay();
    const { session } = await login(relay.handle, "reader@example.com");
    const encoded = encodeURIComponent(session);
    for (const query of [`?ticket=${encoded}`, `?session=${encoded}`, `?token=${encoded}`, ""]) {
      expect((await relay.handle(watch(query))).status).toBe(401);
    }
    expect((await relay.handle(watch("", session))).status).toBe(401);
    expect(relay.watchOpens).toEqual([]);
    // The session itself is untouched by the refusals.
    expect((await relay.handle(get("/v1/account", session))).status).toBe(200);
  });

  test("tickets are not interchangeable with sessions or billing tickets", async () => {
    const relay = makeRelay();
    const { session } = await login(relay.handle, "reader@example.com");
    const ticket = await mintTicket(relay.handle, session);
    // A watch ticket is no bearer credential for the authenticated surface...
    expect((await relay.handle(get("/v1/account", ticket))).status).toBe(401);
    // ...and a billing ticket, hashed in its own domain, opens no socket.
    const billing = await relay.handle(post("/v1/billing/ticket", {}, session));
    const { ticket: billingTicket } = (await billing.json()) as { ticket: string };
    expect((await relay.handle(watch(`?ticket=${encodeURIComponent(billingTicket)}`))).status).toBe(401);
    expect(relay.watchOpens).toEqual([]);
    // The refused attempts did not spend the real ticket.
    expect((await relay.handle(watch(`?ticket=${encodeURIComponent(ticket)}`))).status).toBe(200);
  });
});
