/**
 * Event delivery (docs/architecture/sync-engine.md): every event any device
 * commits reaches every device's log and projections exactly as if nothing
 * had failed. Sealing and HLC order are left out: merging is a pure function
 * of the set of events, which crates/store's own model covers
 * (sync_model_tests.rs).
 *
 *  - A device commits events, pushes its outbox (the relay numbers what is
 *    new and answers with the numbers of all of them), and pulls page by
 *    page: store the page, then the cursor.
 *  - Two devices have been there from the start. A third joins empty: from
 *    the published checkpoint if there is one, then backfills the log up to
 *    the checkpoint's position in the background.
 *  - A device whose log is exactly the mailbox publishes a checkpoint.
 *  - Answers get lost, and a device can die between any two store calls.
 */
module events {
  /** The cursor moves after the page it covers is stored. */
  const PAGE_FIRST: bool
  /** A checkpoint is cut only when the log is exactly the mailbox up to the
   *  cursor (`create_publish_checkpoint`). */
  const EXACT_ONLY: bool
  /** How many crashes, lost answers and account changes a run may have. */
  const FAULTS: int

  val FOUNDERS = Set("a", "b")
  val JOINER = "c"
  val DEVICES = FOUNDERS.union(Set(JOINER))
  /** Which device commits each event. */
  val AUTHOR = Map(1 -> "a", 2 -> "b", 3 -> "a", 4 -> "c")

  type Checkpoint = { position: int, reflects: Set[int] }

  type Device = {
    log: Set[int],
    /** Events known to be in the mailbox (`push_state = synced`). */
    sent: Set[int],
    /** What the projections show. */
    shown: Set[int],
    cursor: int,
    /** The backfill still open, up to `goal`; none when `goal` is 0. */
    goal: int,
    filled: int,
    /** The step a crash can cut off: what a pull still has to store. */
    pulling: int,
    /** Events pushed whose answer has not arrived. */
    pushing: Set[int],
  }

  /** Event ids in the order the relay numbered them. */
  var mailbox: List[int]
  var devices: str -> Device
  var checkpoint: Checkpoint
  var faults: int

  val fresh: Device = {
    log: Set(), sent: Set(), shown: Set(), cursor: 0, goal: 0, filled: 0, pulling: 0, pushing: Set() }

  action init = all {
    mailbox' = [],
    devices' = DEVICES.mapBy(_ => fresh),
    checkpoint' = { position: 0, reflects: Set() },
    faults' = 0,
  }

  def eventAt(seq: int): int = mailbox[seq - 1]
  /** The mailbox's first `n` events. */
  def firstEvents(n: int): Set[int] = 1.to(n).map(seq => eventAt(seq))
  def busy(d: Device): bool = d.pulling != 0 or d.pushing != Set()

  action commit(name) = all {
    val left = AUTHOR.keys().filter(e =>
      AUTHOR.get(e) == name and not(devices.get(name).log.contains(e)) and not(devices.get(name).shown.contains(e)))
    all {
      left != Set(),
      nondet e = oneOf(left)
      devices' = devices.setBy(name, d => { ...d, log: d.log.union(Set(e)), shown: d.shown.union(Set(e)) }),
    },
    mailbox' = mailbox, checkpoint' = checkpoint, faults' = faults,
  }

  /** The relay appends what it does not hold, in one transaction. The outbox
   *  is sent in part or whole. */
  action push(name) = all {
    not(busy(devices.get(name))),
    val outbox = devices.get(name).log.exclude(devices.get(name).sent)
    all {
      outbox != Set(),
      nondet batch = oneOf(outbox.powerset().exclude(Set(Set())))
      val new = batch.exclude(mailbox.indices().map(i => mailbox[i]))
      all {
        mailbox' = new.fold(mailbox, (list, e) => list.append(e)),
        devices' = devices.setBy(name, d => { ...d, pushing: batch }),
      },
    },
    checkpoint' = checkpoint, faults' = faults,
  }
  action pushAnswered(name) = all {
    devices.get(name).pushing != Set(),
    devices' = devices.setBy(name, d => { ...d, sent: d.sent.union(d.pushing), pushing: Set() }),
    mailbox' = mailbox, checkpoint' = checkpoint, faults' = faults,
  }

  /** A page of one event. Storing it settles the push bookkeeping too: a
   *  pulled event is one the mailbox holds. */
  action pull(name) = all {
    val d = devices.get(name)
    val seq = d.cursor + 1
    all {
      not(busy(d)), seq <= mailbox.length(),
      val e = eventAt(seq)
      val stored = { ...d, log: d.log.union(Set(e)), shown: d.shown.union(Set(e)), sent: d.sent.union(Set(e)) }
      devices' = devices.set(name,
        if (PAGE_FIRST) { ...stored, pulling: seq } else { ...d, cursor: seq, pulling: seq }),
    },
    mailbox' = mailbox, checkpoint' = checkpoint, faults' = faults,
  }
  action pullEnds(name) = all {
    val d = devices.get(name)
    all {
      d.pulling != 0,
      val e = eventAt(d.pulling)
      devices' = devices.set(name,
        if (PAGE_FIRST) { ...d, cursor: d.pulling, pulling: 0 }
        else { ...d, log: d.log.union(Set(e)), shown: d.shown.union(Set(e)), sent: d.sent.union(Set(e)), pulling: 0 }),
    },
    mailbox' = mailbox, checkpoint' = checkpoint, faults' = faults,
  }

  /** Cut, upload and publish. The cut is what matters: the file does not
   *  change while it travels. */
  action publish(name) = all {
    val d = devices.get(name)
    all {
      not(busy(d)), d.cursor > checkpoint.position,
      EXACT_ONLY implies and {
        d.goal == 0,
        d.log == d.sent,
        d.log.subseteq(firstEvents(d.cursor)),
      },
      checkpoint' = { position: d.cursor, reflects: d.shown },
    },
    mailbox' = mailbox, devices' = devices, faults' = faults,
  }

  /** An empty device adopts the checkpoint, keeping what it wrote itself. */
  action bootstrap(name) = all {
    val d = devices.get(name)
    all {
      not(busy(d)), d.cursor == 0, d.sent == Set(), checkpoint.position > 0,
      devices' = devices.set(name, {
        ...d, cursor: checkpoint.position, shown: d.log.union(checkpoint.reflects),
        goal: checkpoint.position, filled: 0 }),
    },
    mailbox' = mailbox, checkpoint' = checkpoint, faults' = faults,
  }
  /** One page and the backfill cursor, in one transaction. The projections
   *  already show it. */
  action backfill(name) = all {
    val d = devices.get(name)
    all {
      not(busy(d)), d.goal > 0,
      val e = eventAt(d.filled + 1)
      devices' = devices.set(name, {
        ...d, log: d.log.union(Set(e)), sent: d.sent.union(Set(e)),
        filled: if (d.filled + 1 == d.goal) 0 else d.filled + 1,
        goal: if (d.filled + 1 == d.goal) 0 else d.goal }),
    },
    mailbox' = mailbox, checkpoint' = checkpoint, faults' = faults,
  }

  /** The answer is lost, or the app dies: what the store holds stays. */
  action cutOff(name) = all {
    faults < FAULTS, busy(devices.get(name)),
    devices' = devices.setBy(name, d => { ...d, pulling: 0, pushing: Set() }),
    mailbox' = mailbox, checkpoint' = checkpoint, faults' = faults + 1,
  }

  /** Signed in to the account again after another: nothing is known to be
   *  sent and the cursor is back at the start (`sync_adopt_account`); then the
   *  relay is asked which events it holds (`/v1/events/have`). */
  action adoptAgain(name) = all {
    faults < FAULTS, not(busy(devices.get(name))), devices.get(name).goal == 0,
    devices' = devices.setBy(name, d => {
      ...d, cursor: 0, sent: d.log.intersect(mailbox.indices().map(i => mailbox[i])) }),
    mailbox' = mailbox, checkpoint' = checkpoint, faults' = faults + 1,
  }

  action step = {
    nondet name = oneOf(DEVICES)
    any {
      commit(name), push(name), pushAnswered(name), pull(name), pullEnds(name),
      publish(name), bootstrap(name), backfill(name), cutOff(name), adoptAgain(name),
    }
  }

  // ── What must hold ────────────────────────────────────────────────────────

  /** The mailbox numbers each event once. */
  val oneNumber = mailbox.indices().forall(i => mailbox.indices().forall(j => mailbox[i] == mailbox[j] implies i == j))
  /** An event leaves the outbox only once the mailbox holds it. */
  val honest = DEVICES.forall(name => devices.get(name).sent.subseteq(mailbox.indices().map(i => mailbox[i])))
  /** Nothing behind a cursor is missing: neither from what the device shows,
   *  nor from its log beyond what the open backfill still brings. */
  val noGap = DEVICES.forall(name => {
    val d = devices.get(name)
    d.pulling == 0 implies and {
      firstEvents(d.cursor).subseteq(d.shown),
      firstEvents(d.cursor).exclude(1.to(d.goal).filter(seq => seq > d.filled).map(seq => eventAt(seq))).subseteq(d.log),
    }
  })
  /** A checkpoint shows exactly the mailbox up to its position. */
  val exact = checkpoint.reflects == firstEvents(checkpoint.position)
  val safe = oneNumber and honest and noGap and exact
}

module holds { import events(PAGE_FIRST = true, EXACT_ONLY = true, FAULTS = 1).* }
module holdsDeep { import events(PAGE_FIRST = true, EXACT_ONLY = true, FAULTS = 2).* }
module withoutPageFirst { import events(PAGE_FIRST = false, EXACT_ONLY = true, FAULTS = 1).* }
module withoutExactness { import events(PAGE_FIRST = true, EXACT_ONLY = false, FAULTS = 1).* }
