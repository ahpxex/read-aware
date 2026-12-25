/**
 * Pulling from plain storage, a WebDAV folder (apps/web/src/platform/sync/
 * transport-feed.ts). Nobody numbers the batches there: the device keeps a
 * journal of the ones it has discovered, in the order it did, and its pull
 * cursor is a position in that journal.
 *
 *  - Other devices add batches. A pull lists them, appends the new ones to
 *    the journal, reads the next one, saves the journal, and hands the events
 *    over; the engine stores them, then the cursor.
 *  - A listed batch may not be readable yet. The journal notes it as owed and
 *    the pull moves on; the next listing queues it again.
 *  - The journal lives apart from the cursor and can be lost or fall back to
 *    an older copy; the app can die between any two steps.
 *
 * No batch may be skipped: whatever the cursor has passed is stored, or still
 * owed by the journal the cursor resumes with.
 */
module transportFeed {
  /** The cursor carries a digest of the journal it was computed against, and
   *  only resumes in a journal that reproduces it. */
  const TAGGED: bool
  /** An unreadable batch is noted as owed before the cursor passes it. */
  const OWES: bool

  /** Batches as (device, index); a listing is in this order. */
  val BATCHES = [("a", 0), ("a", 1), ("b", 0)]

  type Batch = (str, int)
  /** `noted`: batches that failed a read once; `owed`: those not read since. */
  type Journal = { order: List[Batch], noted: Set[Batch], owed: Set[Batch] }
  /** What the digest covers: the prefix, and the debts made inside it. */
  type Cursor = { position: int, prefix: List[Batch], debts: Set[Batch] }

  var remote: Set[Batch]
  /** Batches on the server that cannot be read yet. */
  var unreadable: Set[Batch]
  var journal: Journal
  /** An older copy of the journal, which a rollback brings back. */
  var backup: Journal
  var cursor: Cursor
  /** Batches whose events the engine has stored. */
  var stored: Set[Batch]
  /** The page on its way to the engine: its batch, if it was readable. */
  var page: { open: bool, got: Set[Batch], next: Cursor }
  var faults: int

  val empty: Journal = { order: [], noted: Set(), owed: Set() }
  val start: Cursor = { position: 0, prefix: [], debts: Set() }
  val closed = { open: false, got: Set(), next: start }

  action init = all {
    remote' = Set(), unreadable' = Set(), journal' = empty, backup' = empty,
    cursor' = start, stored' = Set(), page' = closed, faults' = 0,
  }

  /** Another device adds its next batch; its upload may still be running. */
  action added = all {
    nondet i = oneOf(BATCHES.indices())
    val batch = BATCHES[i]
    all {
      not(remote.contains(batch)),
      batch._2 == 0 or remote.contains((batch._1, batch._2 - 1)),
      remote' = remote.union(Set(batch)),
      nondet late = oneOf(Set(true, false))
      unreadable' = if (late) unreadable.union(Set(batch)) else unreadable,
    },
    journal' = journal, backup' = backup, cursor' = cursor, stored' = stored, page' = page, faults' = faults,
  }
  action settles = all {
    unreadable != Set(),
    nondet batch = oneOf(unreadable)
    unreadable' = unreadable.exclude(Set(batch)),
    remote' = remote, journal' = journal, backup' = backup, cursor' = cursor, stored' = stored, page' = page,
    faults' = faults,
  }

  pure def known(order: List[Batch]): Set[Batch] = order.indices().map(i => order[i])

  /** `extendJournal`: what is new in listing order, then the debts again. */
  def listed(j: Journal, passed: int): List[Batch] = {
    val news = BATCHES.foldl(j.order, (order, batch) =>
      if (remote.contains(batch) and not(known(order).contains(batch))) order.append(batch) else order)
    val queued = news.indices().filter(i => i >= passed).map(i => news[i])
    BATCHES.foldl(news, (order, batch) =>
      if (j.owed.contains(batch) and not(queued.contains(batch))) order.append(batch) else order)
  }

  /** The debts made for batches first listed inside the prefix. */
  pure def debtsWithin(j: Journal, order: List[Batch], position: int): Set[Batch] =
    j.noted.filter(batch => order.indices().exists(i => i < position and order[i] == batch))

  pure def reproduces(j: Journal, c: Cursor): bool =
    c.position <= j.order.length() and j.order.slice(0, c.position) == c.prefix and
      debtsWithin(j, j.order, c.position) == c.debts

  /** One pull that serves one batch: the journal is saved before the page.
   *  A batch that stays unreadable is queued again on every pull; the bound
   *  only keeps the model finite. */
  action pull = all {
    not(page.open), journal.order.length() <= BATCHES.length() + 1,
    // A cursor past the journal's end has the remote listed first.
    val before = { ...journal, order: listed(journal, 0) }
    val base = if (cursor.position > journal.order.length()) before else journal
    val from = if (TAGGED and not(reproduces(base, cursor))) 0
      else if (cursor.position > base.order.length()) base.order.length() else cursor.position
    val order = listed(journal, from)
    all {
      from < order.length(),
      val batch = order[from]
      // Only the copy that is due is read: an owed batch's last one.
      val due = not((from + 1).to(order.length() - 1).exists(i => order[i] == batch))
      val readable = not(unreadable.contains(batch))
      val owed =
        if (not(due)) journal.owed
        else if (readable) journal.owed.exclude(Set(batch))
        else if (OWES) journal.owed.union(Set(batch))
        else journal.owed
      val saved = { order: order, noted: journal.noted.union(owed), owed: owed }
      all {
        journal' = saved,
        page' = {
          open: true,
          got: if (due and readable) Set(batch) else Set(),
          next: { position: from + 1, prefix: order.slice(0, from + 1), debts: debtsWithin(saved, order, from + 1) },
        },
      },
    },
    remote' = remote, unreadable' = unreadable, backup' = backup, cursor' = cursor, stored' = stored,
    faults' = faults,
  }

  action store = all {
    page.open, page.got != Set(),
    stored' = stored.union(page.got),
    page' = { ...page, got: Set() },
    remote' = remote, unreadable' = unreadable, journal' = journal, backup' = backup, cursor' = cursor,
    faults' = faults,
  }
  action advance = all {
    page.open, page.got == Set(),
    cursor' = page.next, page' = closed,
    remote' = remote, unreadable' = unreadable, journal' = journal, backup' = backup, stored' = stored,
    faults' = faults,
  }

  action die = all {
    faults < 2, page.open, page' = closed, faults' = faults + 1,
    remote' = remote, unreadable' = unreadable, journal' = journal, backup' = backup, cursor' = cursor,
    stored' = stored,
  }
  action keepCopy = all {
    not(page.open), backup != journal, backup' = journal,
    remote' = remote, unreadable' = unreadable, journal' = journal, cursor' = cursor, stored' = stored,
    page' = page, faults' = faults,
  }
  action fallBack = all {
    faults < 2, not(page.open), journal != backup, journal' = backup, faults' = faults + 1,
    remote' = remote, unreadable' = unreadable, backup' = backup, cursor' = cursor, stored' = stored, page' = page,
  }

  action step = any { added, settles, pull, store, advance, die, keepCopy, fallBack }

  // ── What must hold ────────────────────────────────────────────────────────

  /** What the cursor has passed is stored, owed, or queued again ahead of it;
   *  a journal the cursor does not recognise is read from the start. */
  val passed = 0.to(cursor.position - 1).intersect(journal.order.indices())
  val ahead = journal.order.indices().exclude(passed).map(i => journal.order[i])
  val safe = or {
    page.open,
    TAGGED and not(reproduces(journal, cursor)),
    passed.map(i => journal.order[i]).subseteq(stored.union(journal.owed).union(ahead)),
  }
}

module holds { import transportFeed(TAGGED = true, OWES = true).* }
module withoutTag { import transportFeed(TAGGED = false, OWES = true).* }
module withoutDebts { import transportFeed(TAGGED = true, OWES = false).* }
