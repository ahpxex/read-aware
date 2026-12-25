/**
 * One blob key on the relay (apps/relay/src/router.ts `handleBlob`,
 * mailbox-core.ts), with every storage call its own step: R2 has no
 * transactions, and requests from several devices interleave between any two
 * calls.
 *
 *  - Two devices each upload a version of the key as staged parts and commit
 *    it: read what the commit supersedes, swap the descriptor in, sweep.
 *  - Two more delete the key: note the deletion in the mailbox, delete, then
 *    announce it, or take the note back when nothing was there to delete.
 *  - Any request can die between two steps (the client hangs up, the Worker
 *    is evicted). An upload is sent again; a deletion may never be.
 *
 * A device whose upload was accepted trusts the relay's copy from then on and
 * never sends it again, unless the deletion feed tells it to ask. So a copy
 * may only disappear with an announcement still to come for that device.
 */
module relayBlobs {
  /** A commit holds the key's lease in the mailbox while it checks and sweeps. */
  const LEASED: bool
  /** Every deletion is noted, whether or not the shelf looked empty. */
  const NOTE_ALWAYS: bool
  /** Each deletion has a note of its own; otherwise the key has one that
   *  whoever finishes first settles. */
  const NOTE_EACH: bool

  type Upload = { at: str, seen: Set[str] }
  type Deletion = { at: str, seen: Set[str], removed: bool }

  val WRITERS = Set("a", "b")
  val DELETERS = Set("x", "y")
  val NONE = "none"

  /** The version the main object names (a writer's name), or none. */
  var main: str
  /** Versions whose parts are on the shelf. */
  var parts: Set[str]
  var uploads: str -> Upload
  var deletions: str -> Deletion
  /** Devices whose last upload was accepted. */
  var accepted: Set[str]
  /** Deletions noted in the mailbox and not settled yet. */
  var notes: Set[str]
  /** Devices with an announcement they have not read yet. */
  var told: Set[str]
  /** Which writer holds the lease, or none. */
  var lease: str
  var deaths: int

  action init = all {
    main' = NONE,
    parts' = Set(),
    uploads' = WRITERS.mapBy(_ => { at: "new", seen: Set() }),
    deletions' = DELETERS.mapBy(_ => { at: "new", seen: Set(), removed: false }),
    accepted' = Set(),
    notes' = Set(),
    told' = Set(),
    lease' = NONE,
    deaths' = 0,
  }

  action sameShelf = all { main' = main, parts' = parts }
  action sameFeed = all { notes' = notes, told' = told }

  // ── A chunked upload ──────────────────────────────────────────────────────

  action stage(w) = all {
    uploads.get(w).at == "new",
    uploads' = uploads.setBy(w, u => { ...u, at: "staged" }),
    parts' = parts.union(Set(w)),
    main' = main, sameFeed, accepted' = accepted, lease' = lease, deaths' = deaths, deletions' = deletions,
  }

  /** The commit request arrives. The device read the feed before it sent it. */
  action acquire(w) = all {
    uploads.get(w).at == "staged",
    LEASED implies lease == NONE,
    lease' = if (LEASED) w else lease,
    uploads' = uploads.setBy(w, u => { ...u, at: "check" }),
    told' = told.exclude(Set(w)),
    notes' = notes,
    sameShelf, accepted' = accepted, deaths' = deaths, deletions' = deletions,
  }

  /** The staged run is whole, and these other versions are to be swept.
   *  A missing part refuses the commit: the device uploads again. */
  action check(w) = all {
    uploads.get(w).at == "check",
    val whole = parts.contains(w)
    all {
      uploads' = uploads.set(w, if (whole) { at: "swap", seen: parts.exclude(Set(w)) } else { at: "new", seen: Set() }),
      lease' = if (not(whole) and lease == w) NONE else lease,
    },
    sameShelf, sameFeed, accepted' = accepted, deaths' = deaths, deletions' = deletions,
  }

  action swap(w) = all {
    uploads.get(w).at == "swap",
    main' = w,
    uploads' = uploads.setBy(w, u => { ...u, at: "look" }),
    parts' = parts, sameFeed, accepted' = accepted, lease' = lease, deaths' = deaths, deletions' = deletions,
  }

  /** The sweep spares the version the main object names now. */
  action look(w) = all {
    uploads.get(w).at == "look",
    uploads' = uploads.setBy(w, u => { at: "sweep", seen: u.seen.exclude(Set(main)) }),
    sameShelf, sameFeed, accepted' = accepted, lease' = lease, deaths' = deaths, deletions' = deletions,
  }

  action sweep(w) = all {
    uploads.get(w).at == "sweep",
    parts' = parts.exclude(uploads.get(w).seen),
    uploads' = uploads.setBy(w, u => { ...u, at: "answer" }),
    main' = main, sameFeed, accepted' = accepted, lease' = lease, deaths' = deaths, deletions' = deletions,
  }

  action answer(w) = all {
    uploads.get(w).at == "answer",
    uploads' = uploads.set(w, { at: "done", seen: Set() }),
    accepted' = accepted.union(Set(w)),
    lease' = if (lease == w) NONE else lease,
    sameShelf, sameFeed, deaths' = deaths, deletions' = deletions,
  }

  // ── A deletion ────────────────────────────────────────────────────────────

  action note(d) = all {
    deletions.get(d).at == "new",
    val held = main != NONE or parts != Set()
    all {
      deletions' = deletions.set(d, { at: "main", seen: Set(), removed: held }),
      notes' = if (held or NOTE_ALWAYS) notes.union(Set(d)) else notes,
    },
    told' = told, sameShelf, accepted' = accepted, lease' = lease, deaths' = deaths, uploads' = uploads,
  }

  action deleteMain(d) = all {
    deletions.get(d).at == "main",
    deletions' = deletions.setBy(d, r => {
      ...r, at: "parts", seen: parts, removed: r.removed or (NOTE_ALWAYS and main != NONE) }),
    main' = NONE,
    parts' = parts, sameFeed, accepted' = accepted, lease' = lease, deaths' = deaths, uploads' = uploads,
  }

  action deleteParts(d) = all {
    deletions.get(d).at == "parts",
    deletions' = deletions.setBy(d, r => {
      ...r, at: "settle", removed: r.removed or (NOTE_ALWAYS and parts.intersect(r.seen) != Set()) }),
    parts' = parts.exclude(deletions.get(d).seen),
    main' = main, sameFeed, accepted' = accepted, lease' = lease, deaths' = deaths, uploads' = uploads,
  }

  /** Announce the deletion; when nothing was there, only take the note back. */
  action settle(d) = all {
    deletions.get(d).at == "settle",
    deletions' = deletions.setBy(d, r => { ...r, at: "done" }),
    notes' = if (NOTE_EACH) notes.exclude(Set(d)) else Set(),
    told' = if (deletions.get(d).removed) WRITERS else told,
    sameShelf, accepted' = accepted, lease' = lease, deaths' = deaths, uploads' = uploads,
  }

  // ── Failures ──────────────────────────────────────────────────────────────

  val COMMITTING = Set("check", "swap", "look", "sweep", "answer")
  val DELETING = Set("main", "parts", "settle")

  /** The commit dies. The device sends it again; its lease lapses. */
  action commitDies(w) = all {
    deaths < 2,
    COMMITTING.contains(uploads.get(w).at),
    uploads' = uploads.set(w, { at: "staged", seen: Set() }),
    deaths' = deaths + 1,
    sameShelf, sameFeed, accepted' = accepted, lease' = lease, deletions' = deletions,
  }

  /** The deletion dies. Its device may ask again, which is another deletion
   *  with a note of its own (the second deleter), or never. */
  action deletionDies(d) = all {
    deaths < 2,
    DELETING.contains(deletions.get(d).at),
    deletions' = deletions.setBy(d, r => { ...r, at: "done" }),
    deaths' = deaths + 1,
    sameShelf, sameFeed, accepted' = accepted, lease' = lease, uploads' = uploads,
  }

  /** A holder stops acting before its lease expires (router.ts
   *  `BLOB_LEASE_MS`), so a lapsed lease was held by a request that died. */
  action lapse = all {
    lease != NONE,
    not(COMMITTING.contains(uploads.get(lease).at)),
    lease' = NONE,
    sameShelf, sameFeed, accepted' = accepted, deaths' = deaths, uploads' = uploads, deletions' = deletions,
  }

  /** The feed announces a note whose request is long gone. */
  action announceLeftover = all {
    val left = notes.filter(d => not(DELETING.contains(deletions.get(d).at)))
    all { left != Set(), notes' = notes.exclude(left) },
    told' = WRITERS,
    sameShelf, accepted' = accepted, lease' = lease, deaths' = deaths, uploads' = uploads, deletions' = deletions,
  }

  action step = any {
    { nondet w = oneOf(WRITERS)
      any { stage(w), acquire(w), check(w), swap(w), look(w), sweep(w), answer(w), commitDies(w) } },
    { nondet d = oneOf(DELETERS)
      any { note(d), deleteMain(d), deleteParts(d), settle(d), deletionDies(d) } },
    lapse,
    announceLeftover,
  }

  // ── What must hold ────────────────────────────────────────────────────────

  /** The key's main object names a version that has its parts. */
  val whole = main != NONE and parts.contains(main)

  /** A device whose upload was accepted finds the key on the relay, or an
   *  announcement will make it ask. */
  val safe = accepted.forall(w => whole or notes != Set() or told.contains(w))
}

module holds {
  import relayBlobs(LEASED = true, NOTE_ALWAYS = true, NOTE_EACH = true).*
}
module withoutLease {
  import relayBlobs(LEASED = false, NOTE_ALWAYS = true, NOTE_EACH = true).*
}
module withoutNote {
  import relayBlobs(LEASED = true, NOTE_ALWAYS = false, NOTE_EACH = true).*
}
module withSharedNote {
  import relayBlobs(LEASED = true, NOTE_ALWAYS = true, NOTE_EACH = false).*
}
