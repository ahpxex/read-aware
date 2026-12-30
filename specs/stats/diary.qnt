/**
 * What the stats page says of a log: the time, the marks and the finished
 * books of each day, told as a diary (apps/web/src/features/stats/lib,
 * `readingRecord` and `diaryOf`), over the projections the store makes of it
 * (crates/store/src/storage/apply.rs).
 *
 * The log is every event some device has committed, in the order of their
 * clocks, and there is no delivery here: a device replays what it holds in
 * that order whichever way it came (specs/sync/events.qnt), and the events it
 * holds so far are themselves a log this model reaches. What holds of every
 * log holds of every device at every moment of a sync.
 *
 *  - Two books are in the library from the start, with one content: a sync
 *    may find them to be one and merge the second into the first. Either may
 *    be removed, and a removal be voided by a device that kept the book.
 *  - Reading, marks and finishing name a book and a day. An event for the
 *    merged-away book counts for the one that is left, whenever it was made.
 */
module diary {
  /** Events of the merged-away book are read as the other's (`book_aliases`). */
  const ALIASED: bool
  /** A merge adds up the time of both, day by day. */
  const SUMMED: bool
  /** Of two books read as long, every device puts the same one first. */
  const TIE_BROKEN: bool
  /** The diary has the days something was marked or finished on, read or not. */
  const EVERY_DAY: bool
  /** Time of a removed book is told apart, and its days are not called idle. */
  const REMOVED_TOLD: bool
  /** A day with more to say than one book's time stands alone. */
  const APART: bool
  /** Every order of events is looked at, and not only one of those that come to the same. */
  const EVERY_ORDER: bool
  /** Events in a log. */
  const LENGTH: int

  val BOOKS = Set(1, 2)
  val DAYS = 1.to(3)

  type Event = { kind: str, book: int, day: int }
  val EVENTS: Set[Event] = Set(
    tuples(Set("read"), BOOKS, DAYS),
    // A day apart from each other, and from the ends.
    tuples(Set("finished"), BOOKS, Set(1, 2)),
    tuples(Set("marked"), BOOKS, Set(2, 3)),
    tuples(Set("unfinished", "removed", "restored"), BOOKS, Set(0)),
    tuples(Set("merged"), Set(2), Set(0)),
  ).flatten().map(((kind, book, day)) => { kind: kind, book: book, day: day })

  /**
   * Two events next to each other whose order changes nothing the page says.
   * Time counts for a book in the library or not, so what else happens to the
   * book does not matter to it; of two books it matters which was read last,
   * as a merge keeps the state of that one. A mark needs its book there.
   * A merge changes what an event before or after it counts for.
   */
  def eitherWay(a: Event, b: Event): bool = and {
    a.kind != "merged", b.kind != "merged",
    if (a.kind == "read" and b.kind == "read") a.book == b.book
    else or {
      a.kind == "read", b.kind == "read",
      (a.kind == "marked" or b.kind == "marked") and a.kind != "removed" and b.kind != "removed",
    },
  }
  def rank(event: Event): int =
    (if (event.kind == "read") 0 else if (event.kind == "marked") 100 else 200) + 10 * event.book + event.day

  var log: List[Event]
  action init = log' = []
  /** Any log becomes one of those left by exchanging such neighbours, so leaving the others out misses nothing. */
  action step = all {
    log.length() < LENGTH,
    nondet event = oneOf(EVENTS)
    all {
      if (EVERY_ORDER or log.length() == 0) true
      else if (eitherWay(log[log.length() - 1], event)) rank(log[log.length() - 1]) <= rank(event)
      else true,
      log' = log.append(event),
    },
  }

  // ── What the store makes of a log ─────────────────────────────────────────

  type Store = {
    live: Set[int],
    /** The second book was merged into the first. */
    merged: bool,
    time: (int, int) -> int,
    /** The day each book was finished; 0 while it is not. */
    finished: int -> int,
    /** Marks by the event that made them. */
    marks: Set[{ id: int, book: int, day: int }],
    /** When each was last read: a merge keeps the state of the later. */
    readAt: int -> int,
  }
  val empty: Store = {
    live: BOOKS, merged: false, time: tuples(BOOKS, DAYS).mapBy(_ => 0),
    finished: BOOKS.mapBy(_ => 0), marks: Set(), readAt: BOOKS.mapBy(_ => 0) }

  def merge(store: Store): Store =
    if (store.live != BOOKS) store
    else {
      ...store, live: Set(1), merged: true,
      time: tuples(BOOKS, DAYS).mapBy(((book, day)) =>
        if (book == 2) 0
        else if (SUMMED) store.time.get((1, day)) + store.time.get((2, day))
        else if (store.time.get((1, day)) > 0) store.time.get((1, day)) else store.time.get((2, day))),
      finished: Map(1 -> store.finished.get(if (store.readAt.get(2) > store.readAt.get(1)) 2 else 1), 2 -> 0),
      marks: store.marks.map(mark => { ...mark, book: 1 }),
    }

  /** A later restore keeps the book: the removal never was. */
  def voided(book: int, at: int): bool =
    log.indices().exists(i => i > at and log[i].kind == "restored" and log[i].book == book)

  def applied(store: Store, at: int): Store = {
    val event = log[at]
    val book = if (ALIASED and store.merged and event.kind != "removed") 1 else event.book
    if (event.kind == "read")
      { ...store, time: store.time.setBy((book, event.day), ms => ms + 1), readAt: store.readAt.set(book, at + 1) }
    else if (event.kind == "merged") merge(store)
    else if (not(store.live.contains(book))) store
    else if (event.kind == "finished")
      // The day it was finished, not the day it was said again.
      { ...store, finished: store.finished.setBy(book, day => if (day == 0) event.day else day) }
    else if (event.kind == "unfinished") { ...store, finished: store.finished.set(book, 0) }
    else if (event.kind == "marked")
      { ...store, marks: store.marks.union(Set({ id: at, book: book, day: event.day })) }
    else if (event.kind == "removed" and not(voided(book, at)))
      { ...store, live: store.live.exclude(Set(book)), marks: store.marks.filter(mark => mark.book != book),
        finished: store.finished.set(book, 0) }
    else store
  }

  val store: Store = range(0, log.length()).foldl(empty, (made, at) => applied(made, at))

  // ── What the page makes of the store ──────────────────────────────────────

  type Entry = {
    from: int, to: int, books: Set[int], ms: int, finished: Set[int], marks: Set[int],
    /** One book was read and there is no more to say. */
    plain: bool,
    /** Days without reading between this entry and the next. */
    idle: Set[int],
  }
  type Page = { entries: List[Entry], removed: int -> int, covers: int -> Set[int] }

  def sumOver(items: Set[int], amount: (int) => int): int = items.fold(0, (total, one) => total + amount(one))

  val page: Page = {
    val made = store
    def readOn(day: int): Set[int] = made.live.filter(book => made.time.get((book, day)) > 0)
    val removed = DAYS.mapBy(day => sumOver(BOOKS.exclude(made.live), book => made.time.get((book, day))))
    def longest(day: int): Set[int] = {
      val first = readOn(day).filter(book =>
        readOn(day).forall(other => made.time.get((other, day)) <= made.time.get((book, day))))
      if (TIE_BROKEN) first.filter(book => first.forall(other => book <= other)) else first
    }
    def begunOn(day: int): bool =
      readOn(day).exists(book => DAYS.forall(before => before < day implies made.time.get((book, before)) == 0))
    def told(day: int): Entry = {
      val finished = made.live.filter(book => made.finished.get(book) == day)
      val marks = made.marks.filter(mark => mark.day == day).map(mark => mark.id)
      { from: day, to: day, books: readOn(day), ms: sumOver(readOn(day), book => made.time.get((book, day))),
        finished: finished, marks: marks, idle: Set(),
        plain: readOn(day).size() == 1 and (APART implies
          not(begunOn(day)) and finished == Set() and marks == Set()) }
    }
    def isTold(entry: Entry): bool =
      entry.books != Set() or (EVERY_DAY and (entry.finished != Set() or entry.marks != Set()))
    val entries = range(1, 4).foldl([], (list, day) => {
      val entry = told(day)
      if (not(isTold(entry))) list
      else if (list.length() == 0) [entry]
      else {
        val last = list[list.length() - 1]
        if (last.plain and entry.plain and last.to + 1 == day and last.books == entry.books)
          // Only the days and the time go into it: a run has nothing else to say.
          list.replaceAt(list.length() - 1, { ...last, to: day, ms: last.ms + entry.ms })
        else
          list.replaceAt(list.length() - 1, {
            ...last,
            idle: DAYS.filter(between => and {
              last.to < between, between < day, REMOVED_TOLD implies removed.get(between) == 0 }),
          }).append(entry)
      }
    })
    { entries: entries, removed: if (REMOVED_TOLD) removed else DAYS.mapBy(_ => 0), covers: DAYS.mapBy(longest) }
  }

  // ── What must hold ────────────────────────────────────────────────────────

  /** What was read on a day, whatever became of the book since. */
  def recorded(day: int): int =
    log.indices().filter(i => log[i].kind == "read" and log[i].day == day).size()

  val entriesNow = page.entries.indices().map(i => page.entries[i])

  /** All that was read is told, and none of it twice. */
  val allTheTime =
    sumOver(DAYS, day => recorded(day)) ==
      sumOver(page.entries.indices(), i => page.entries[i].ms) + sumOver(DAYS, day => page.removed.get(day))
  /** What was read of the book merged away is not told as that of a removed one. */
  val mergedCounts = (store.merged and store.live.contains(1)) implies DAYS.forall(day => page.removed.get(day) == 0)
  /** No day is in two entries, and they stand in order. */
  val oneEntryADay = page.entries.indices().forall(i =>
    i == 0 or page.entries[i - 1].to < page.entries[i].from)
  /** Every mark there is and every book finished is told, once, on its day. */
  val allTheMarks = and {
    store.marks.forall(mark => entriesNow.exists(entry =>
      entry.marks.contains(mark.id) and entry.from == mark.day and entry.to == mark.day)),
    store.live.forall(book => store.finished.get(book) == 0 or entriesNow.exists(entry =>
      entry.finished.contains(book) and entry.from == store.finished.get(book) and entry.to == entry.from)),
  }
  /** Nothing is told of a book that is not in the library. */
  val onlyTheLibrary = entriesNow.forall(entry => entry.books.union(entry.finished).subseteq(store.live))
  /** A day that is said to be without reading was. */
  val trulyIdle = entriesNow.forall(entry => entry.idle.forall(day => recorded(day) == 0))
  /** A day read has one cover, the same on every device. */
  val oneCover = DAYS.forall(day =>
    page.covers.get(day).size() == (if (entriesNow.exists(entry =>
      entry.books != Set() and entry.from <= day and day <= entry.to)) 1 else 0))

  val safe = and {
    allTheTime, mergedCounts, oneEntryADay, allTheMarks, onlyTheLibrary, trulyIdle, oneCover,
  }
}

module holds { import diary(ALIASED = true, SUMMED = true, TIE_BROKEN = true, EVERY_DAY = true, REMOVED_TOLD = true, APART = true, EVERY_ORDER = true, LENGTH = 4).* }
module holdsDeep { import diary(ALIASED = true, SUMMED = true, TIE_BROKEN = true, EVERY_DAY = true, REMOVED_TOLD = true, APART = true, EVERY_ORDER = false, LENGTH = 5).* }
/** Read on a device that had not seen the merge: its time is a removed book's. */
module withoutAlias { import diary(ALIASED = false, SUMMED = true, TIE_BROKEN = true, EVERY_DAY = true, REMOVED_TOLD = true, APART = true, EVERY_ORDER = true, LENGTH = 4).* }
/** Both copies read on one day: the time of one is lost. */
module withoutSum { import diary(ALIASED = true, SUMMED = false, TIE_BROKEN = true, EVERY_DAY = true, REMOVED_TOLD = true, APART = true, EVERY_ORDER = true, LENGTH = 4).* }
/** Two books read as long: the cover of the day is a matter of chance. */
module withoutTieBreak { import diary(ALIASED = true, SUMMED = true, TIE_BROKEN = false, EVERY_DAY = true, REMOVED_TOLD = true, APART = true, EVERY_ORDER = true, LENGTH = 4).* }
/** A mark brought in from another app, on a day nothing was read here. */
module withoutEveryDay { import diary(ALIASED = true, SUMMED = true, TIE_BROKEN = true, EVERY_DAY = false, REMOVED_TOLD = true, APART = true, EVERY_ORDER = true, LENGTH = 4).* }
/** A book removed: the hours that went to it are gone without a word. */
module withoutRemovedTime { import diary(ALIASED = true, SUMMED = true, TIE_BROKEN = true, EVERY_DAY = true, REMOVED_TOLD = false, APART = true, EVERY_ORDER = true, LENGTH = 4).* }
/** Days in a row told as one, though something was marked on the second. */
module withoutApart { import diary(ALIASED = true, SUMMED = true, TIE_BROKEN = true, EVERY_DAY = true, REMOVED_TOLD = true, APART = false, EVERY_ORDER = true, LENGTH = 4).* }
