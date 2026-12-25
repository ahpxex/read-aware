/**
 * Moving a device from one account to another while a sync cycle runs
 * (apps/web/src/platform/sync/sync-scheduler.ts, `persistConnection`). Cycles
 * are not cancelled: a request can take minutes, and nothing waits for it.
 *
 *  - A cycle takes the master key, sends an event sealed under it with
 *    whatever session the device has at that moment, records it as sent,
 *    pulls, and stores the cursor it reached.
 *  - The change stores the new session, then the new key, then resets the
 *    bookkeeping to the new account ("nothing is known to be sent"), then
 *    names the new account in the profile.
 *  - The app can quit, or a store call fail, between any two of these. What
 *    was stored stays; at the next start sync runs if the profile says so.
 *
 * The new account must never receive anything sealed under the old key (its
 * devices could not open it and would stop there), and no answer of the old
 * account may count as the new one's.
 */
module connection {
  /** The change first retires the running engine: it sends and stores nothing
   *  more, a store call already under way is waited for, and no new cycle
   *  starts before the change is complete. */
  const RETIRES: bool
  /** The change first turns sync off in the profile, and back on last. */
  const OFF_FIRST: bool

  val OLD = 1
  val NEW = 2
  val ACCOUNTS = Set(OLD, NEW)

  type Cycle = { at: str, key: int, answeredBy: int, retired: bool }

  var session: int
  var masterKey: int
  /** The account the bookkeeping below is about (`bookkeeping_account_id`). */
  var books: int
  var sent: bool
  var cursor: int
  /** Whether the other device's event has reached this device, per account. */
  var pulled: Set[int]
  /** The keys the events each account's mailbox holds are sealed under. */
  var mailbox: int -> Set[int]
  var cycle: Cycle
  var change: str
  /** The profile's `syncEnabled`. */
  var syncOn: bool
  var deaths: int

  val resting: Cycle = { at: "rest", key: 0, answeredBy: 0, retired: false }

  action init = all {
    session' = OLD, masterKey' = OLD, books' = OLD, sent' = false, cursor' = 0, pulled' = Set(),
    mailbox' = ACCOUNTS.mapBy(_ => Set()), cycle' = resting, change' = "none",
    syncOn' = true, deaths' = 0,
  }

  action sameCredentials = all { session' = session, masterKey' = masterKey }
  action sameLife = all { syncOn' = syncOn, deaths' = deaths }
  action sameBooks = all { books' = books, sent' = sent, cursor' = cursor, pulled' = pulled }

  // ── A cycle ───────────────────────────────────────────────────────────────

  action begin = all {
    cycle.at == "rest", syncOn,
    RETIRES implies Set("none", "done").contains(change),
    cycle' = { at: if (sent) "ask" else "send", key: masterKey, answeredBy: 0, retired: false },
    sameCredentials, sameBooks, mailbox' = mailbox, change' = change, sameLife,
  }

  /** A retired engine fails at its next request or store call. */
  action fails = all {
    cycle.retired, cycle.at != "storing-sent", cycle.at != "storing-cursor",
    cycle' = resting,
    sameCredentials, sameBooks, mailbox' = mailbox, change' = change, sameLife,
  }

  action push = all {
    cycle.at == "send", not(cycle.retired),
    mailbox' = mailbox.setBy(session, held => held.union(Set(cycle.key))),
    cycle' = { ...cycle, at: "sent", answeredBy: session },
    sameCredentials, sameBooks, change' = change, sameLife,
  }
  /** Any time may pass between an answer and the store call it leads to. */
  action storeSent = all {
    cycle.at == "sent", not(cycle.retired),
    cycle' = { ...cycle, at: "storing-sent" },
    sameCredentials, sameBooks, mailbox' = mailbox, change' = change, sameLife,
  }
  action storedSent = all {
    cycle.at == "storing-sent",
    sent' = true,
    cycle' = { ...cycle, at: "ask" },
    books' = books, cursor' = cursor, pulled' = pulled,
    sameCredentials, mailbox' = mailbox, change' = change, sameLife,
  }

  /** The other device's event is the first in either mailbox. */
  action pull = all {
    cycle.at == "ask", not(cycle.retired),
    cycle' = if (cursor == 0) { ...cycle, at: "pulled", answeredBy: session } else resting,
    sameCredentials, sameBooks, mailbox' = mailbox, change' = change, sameLife,
  }
  action storeCursor = all {
    cycle.at == "pulled", not(cycle.retired),
    cycle' = { ...cycle, at: "storing-cursor" },
    sameCredentials, sameBooks, mailbox' = mailbox, change' = change, sameLife,
  }
  action storedCursor = all {
    cycle.at == "storing-cursor",
    cursor' = 1,
    pulled' = pulled.union(Set(cycle.answeredBy)),
    cycle' = resting,
    books' = books, sent' = sent,
    sameCredentials, mailbox' = mailbox, change' = change, sameLife,
  }

  // ── The change ────────────────────────────────────────────────────────────

  action retire = all {
    change == "none", change' = "retired",
    cycle' = if (RETIRES and cycle.at != "rest") { ...cycle, retired: true } else cycle,
    sameCredentials, sameBooks, mailbox' = mailbox, sameLife,
  }
  action turnOff = all {
    change == "retired", change' = "off",
    // The store call under way, if any, is waited for.
    RETIRES implies not(Set("storing-sent", "storing-cursor").contains(cycle.at)),
    syncOn' = if (OFF_FIRST) false else syncOn, deaths' = deaths,
    sameCredentials, sameBooks, mailbox' = mailbox, cycle' = cycle,
  }
  action newSession = all {
    change == "off", change' = "session", sameLife,
    session' = NEW, masterKey' = masterKey,
    sameBooks, mailbox' = mailbox, cycle' = cycle,
  }
  action newKey = all {
    change == "session", change' = "key", sameLife,
    masterKey' = NEW, session' = session,
    sameBooks, mailbox' = mailbox, cycle' = cycle,
  }
  /** `sync_adopt_account`. */
  action adopt = all {
    change == "key", change' = "adopted", sameLife,
    books' = NEW, sent' = false, cursor' = 0, pulled' = pulled,
    sameCredentials, mailbox' = mailbox, cycle' = cycle,
  }
  action bind = all {
    change == "adopted", change' = "done",
    syncOn' = true, deaths' = deaths,
    sameCredentials, sameBooks, mailbox' = mailbox, cycle' = cycle,
  }

  /** The app quits: what was under way is gone, and nothing resumes the
   *  change but the reader, who starts it over. */
  action die = all {
    deaths < 1, deaths' = deaths + 1, syncOn' = syncOn,
    cycle' = resting, change' = if (change == "done") "done" else "none",
    sameCredentials, sameBooks, mailbox' = mailbox,
  }

  action step = any {
    begin, fails, push, storeSent, storedSent, pull, storeCursor, storedCursor,
    retire, turnOff, newSession, newKey, adopt, bind, die,
  }

  // ── What must hold ────────────────────────────────────────────────────────

  /** Every device of an account can open what its mailbox holds. */
  val readable = ACCOUNTS.forall(account => mailbox.get(account).subseteq(Set(account)))
  /** "Sent" and the cursor are about the account they are kept for. */
  val honest = and {
    sent implies mailbox.get(books) != Set(),
    cursor > 0 implies pulled.contains(books),
  }
  val safe = readable and honest
}

module holds { import connection(RETIRES = true, OFF_FIRST = true).* }
module withoutRetiring { import connection(RETIRES = false, OFF_FIRST = true).* }
module withoutOffFirst { import connection(RETIRES = true, OFF_FIRST = false).* }
