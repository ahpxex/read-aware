/**
 * The reading time on the stats page (apps/web/src/state/ui.ts,
 * `reloadReadingStats`): the page holds a copy of what the store has, and the
 * copy is the store's again once nothing is under way.
 *
 *  - A tick of reading is added to the page at once, and to the open session
 *    in the store a moment later (`useReadingTimeTracker`, `accrue`).
 *  - A session closes: what is open becomes settled, in one transaction.
 *    Everyone is told after it.
 *  - A sync adds what another device read, and tells the page after it.
 *  - Being told, the page reads the store again. A read finds what the store
 *    has at one moment and reaches the page at a later one, and takes the
 *    place of all the page had.
 */
module readingTime {
  /** One read at a time, and what is asked for during it is read by another
   *  one after it. */
  const ONE_AT_A_TIME: bool
  /** A read brings the time of the open session too. */
  const WITH_OPEN: bool
  /** The page reads again once a session has closed. */
  const ON_CLOSE: bool
  /** How many ticks, and how many syncs, a run may have. */
  const TICKS: int
  const SYNCS: int

  /** A read: whether the store has answered, and with what. `behind` is
   *  whether a tick was on its way to the store then, or came since: the
   *  answer is without it. */
  type Read = { answered: bool, found: int, behind: bool }

  var settled: int
  var open: int
  var shown: int
  /** Ticks on the page and not yet in the store. */
  var onTheWay: int
  /** Reads begun, by when they were. */
  var reads: int -> Read
  var begun: int
  /** One asked for while another ran. */
  var again: bool
  /** Changes in the store the page has not been told of. */
  var untold: int
  /** The last read to arrive was without a tick, which the page then lost. */
  var behind: bool
  var ticks: int
  var syncs: int

  val inStore = settled + open
  val idle = reads.keys() == Set() and untold == 0 and onTheWay == 0

  action init = all {
    settled' = 0, open' = 0, shown' = 0, onTheWay' = 0,
    reads' = Map(), begun' = 0, again' = false, untold' = 0, behind' = false,
    ticks' = 0, syncs' = 0,
  }

  action tick = all {
    ticks < TICKS,
    ticks' = ticks + 1, shown' = shown + 1, onTheWay' = onTheWay + 1,
    // One that comes while a read is on its way is not in its answer.
    reads' = reads.keys().mapBy(id => { ...reads.get(id), behind: true }),
    settled' = settled, open' = open, begun' = begun, again' = again,
    untold' = untold, behind' = behind, syncs' = syncs,
  }
  action tickStored = all {
    onTheWay > 0,
    onTheWay' = onTheWay - 1, open' = open + 1,
    settled' = settled, shown' = shown, reads' = reads, begun' = begun, again' = again,
    untold' = untold, behind' = behind, ticks' = ticks, syncs' = syncs,
  }

  /** The reader leaves the book, the hour is over, or they rest. What was
   *  ticked is stored first (`trace.close`). */
  action close = all {
    open > 0, onTheWay == 0,
    settled' = settled + open, open' = 0,
    untold' = if (ON_CLOSE) untold + 1 else untold,
    shown' = shown, onTheWay' = onTheWay, reads' = reads, begun' = begun, again' = again,
    behind' = behind, ticks' = ticks, syncs' = syncs,
  }
  action sync = all {
    syncs < SYNCS,
    syncs' = syncs + 1, settled' = settled + 1, untold' = untold + 1,
    open' = open, shown' = shown, onTheWay' = onTheWay, reads' = reads, begun' = begun, again' = again,
    behind' = behind, ticks' = ticks,
  }

  val aRead: Read = { answered: false, found: 0, behind: false }

  /** Told of a change, the page reads the store. */
  action told = all {
    untold > 0, untold' = untold - 1,
    if (ONE_AT_A_TIME and reads.keys() != Set()) all {
      again' = true, reads' = reads, begun' = begun,
    } else all {
      again' = again, begun' = begun + 1, reads' = reads.put(begun + 1, aRead),
    },
    settled' = settled, open' = open, shown' = shown, onTheWay' = onTheWay,
    behind' = behind, ticks' = ticks, syncs' = syncs,
  }
  action storeAnswers(id) = all {
    not(reads.get(id).answered),
    reads' = reads.set(id, {
      answered: true, found: if (WITH_OPEN) inStore else settled,
      behind: onTheWay > 0 }),
    settled' = settled, open' = open, shown' = shown, onTheWay' = onTheWay, begun' = begun, again' = again,
    untold' = untold, behind' = behind, ticks' = ticks, syncs' = syncs,
  }
  action arrives(id) = all {
    reads.get(id).answered,
    shown' = reads.get(id).found,
    behind' = reads.get(id).behind,
    val others = reads.keys().exclude(Set(id)).mapBy(other => reads.get(other))
    if (again) all {
      again' = false, begun' = begun + 1, reads' = others.put(begun + 1, aRead),
    } else all {
      again' = false, begun' = begun, reads' = others,
    },
    settled' = settled, open' = open, onTheWay' = onTheWay,
    untold' = untold, ticks' = ticks, syncs' = syncs,
  }

  action step = any {
    tick, tickStored, close, sync, told,
    all {
      reads.keys() != Set(),
      nondet id = oneOf(reads.keys())
      any { storeAnswers(id), arrives(id) },
    },
  }

  // ── What must hold ────────────────────────────────────────────────────────

  /** The page never says more than was read. */
  val neverMore = shown <= inStore + onTheWay
  /** With no book open, and nothing under way, it says all that was read. */
  val allOfIt = (idle and open == 0) implies shown == settled
  /** With one open too, but for a tick that crossed with a read; the close
   *  brings that one back. */
  val allButATick = (idle and not(behind)) implies shown == inStore
  val safe = neverMore and allOfIt and allButATick
}

module holds { import readingTime(ONE_AT_A_TIME = true, WITH_OPEN = true, ON_CLOSE = true, TICKS = 3, SYNCS = 2).* }
module holdsDeep { import readingTime(ONE_AT_A_TIME = true, WITH_OPEN = true, ON_CLOSE = true, TICKS = 6, SYNCS = 5).* }
/** Reads side by side: an older one arrives last and takes back what a newer one brought. */
module withoutOrder { import readingTime(ONE_AT_A_TIME = false, WITH_OPEN = true, ON_CLOSE = true, TICKS = 3, SYNCS = 2).* }
/** A sync while a book is open takes the time of its session off the page. */
module withoutOpenSessions { import readingTime(ONE_AT_A_TIME = true, WITH_OPEN = false, ON_CLOSE = true, TICKS = 3, SYNCS = 2).* }
/** A tick that crossed with a read stays missing. */
module withoutClose { import readingTime(ONE_AT_A_TIME = true, WITH_OPEN = true, ON_CLOSE = false, TICKS = 3, SYNCS = 2).* }
