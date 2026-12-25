/**
 * Publishing checkpoints on the relay (apps/relay/src/router.ts,
 * `handlePublishSnapshot` and `sweepUnclaimedSnapshots`). The account's slot
 * names the checkpoint a new device starts from.
 *
 *  - Two devices each upload a checkpoint, then publish it: check the upload
 *    is there, check the slot, write the slot, release what it replaced.
 *    A device may sleep between the two, and may send a publish twice.
 *  - Every upload and publish also sweeps uploads no slot claims that nobody
 *    has written to for an hour: read the claims, then delete.
 *
 * A slot must always name a checkpoint that is there, and never go back to an
 * older one.
 */
module snapshots {
  /** The slot is written only over an older checkpoint, in one statement. */
  const NEWER_ONLY: bool
  /** A checkpoint is published only soon after its upload, well before the
   *  sweep would take it for abandoned. */
  const FRESH_ONLY: bool

  /** A checkpoint is named by the mailbox position it reaches. */
  val CHECKPOINTS = Set(1, 2)
  val PUBLISHES = CHECKPOINTS.union(Set(11, 12))
  /** A second publish request for the same checkpoint. */
  def checkpointOf(request: int): int = if (request > 10) request - 10 else request

  type Publish = { at: str, replaces: int }
  type Sweep = { at: str, takes: Set[int] }

  var slot: int
  var highest: int
  var shelf: Set[int]
  /** Uploads the sweep would call abandoned (an hour old). */
  var stale: Set[int]
  var uploaded: Set[int]
  var publishes: int -> Publish
  var sweep: Sweep

  action init = all {
    slot' = 0, highest' = 0, shelf' = Set(), stale' = Set(), uploaded' = Set(),
    publishes' = PUBLISHES.mapBy(_ => { at: "new", replaces: 0 }),
    sweep' = { at: "rest", takes: Set() },
  }

  action upload(c) = all {
    not(uploaded.contains(c)),
    uploaded' = uploaded.union(Set(c)), shelf' = shelf.union(Set(c)),
    slot' = slot, highest' = highest, stale' = stale, publishes' = publishes, sweep' = sweep,
  }

  /** An hour passes. No request lives that long: those under way finished. */
  action age = all {
    sweep.at == "rest",
    publishes.keys().forall(p => Set("new", "refused", "done").contains(publishes.get(p).at)),
    stale' = shelf,
    slot' = slot, highest' = highest, shelf' = shelf, uploaded' = uploaded, publishes' = publishes, sweep' = sweep,
  }

  action check(p) = all {
    publishes.get(p).at == "new",
    uploaded.contains(checkpointOf(p)),
    val c = checkpointOf(p)
    val there = shelf.contains(c) and (FRESH_ONLY implies not(stale.contains(c)))
    val accepted = there and (slot == c or slot < c)
    publishes' = publishes.set(p, { at: if (accepted) "write" else "refused", replaces: slot }),
    slot' = slot, highest' = highest, shelf' = shelf, stale' = stale, uploaded' = uploaded, sweep' = sweep,
  }

  action write(p) = all {
    publishes.get(p).at == "write",
    val c = checkpointOf(p)
    val wins = NEWER_ONLY implies slot <= c
    all {
      slot' = if (wins) c else slot,
      highest' = if (wins and c > highest) c else highest,
      publishes' = publishes.setBy(p, r => { ...r, at: if (wins) "release" else "refused" }),
    },
    shelf' = shelf, stale' = stale, uploaded' = uploaded, sweep' = sweep,
  }

  action release(p) = all {
    publishes.get(p).at == "release",
    val old = publishes.get(p).replaces
    shelf' = if (old != checkpointOf(p)) shelf.exclude(Set(old)) else shelf,
    publishes' = publishes.setBy(p, r => { ...r, at: "done" }),
    slot' = slot, highest' = highest, stale' = stale, uploaded' = uploaded, sweep' = sweep,
  }

  action beginSweep = all {
    sweep.at == "rest",
    sweep' = { at: "delete", takes: stale.exclude(Set(slot)) },
    slot' = slot, highest' = highest, shelf' = shelf, stale' = stale, uploaded' = uploaded, publishes' = publishes,
  }
  action endSweep = all {
    sweep.at == "delete",
    shelf' = shelf.exclude(sweep.takes),
    sweep' = { at: "rest", takes: Set() },
    slot' = slot, highest' = highest, stale' = stale, uploaded' = uploaded, publishes' = publishes,
  }

  action step = any {
    { nondet c = oneOf(CHECKPOINTS) upload(c) },
    { nondet p = oneOf(PUBLISHES) any { check(p), write(p), release(p) } },
    age, beginSweep, endSweep,
  }

  val named = slot != 0 implies shelf.contains(slot)
  val forward = slot == highest
  val safe = named and forward
}

module holds { import snapshots(NEWER_ONLY = true, FRESH_ONLY = true).* }
module withoutOrder { import snapshots(NEWER_ONLY = false, FRESH_ONLY = true).* }
module withoutFreshness { import snapshots(NEWER_ONLY = true, FRESH_ONLY = false).* }
