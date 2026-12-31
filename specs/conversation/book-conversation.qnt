/**
 * One book's conversation, which the chat panel, a passage's note card and the
 * notes panel all show and all write (apps/web/src/features/ai/hooks/
 * useBookConversation.ts, lib/live-turns.ts, lib/conversation-store.ts,
 * domain/conversation-runtime.ts). The surfaces read one state, so the model
 * has one screen; what can go wrong lies between it, the store, the turn being
 * answered and what else happens to the conversation meanwhile:
 *
 *  - A turn saves the question, answers it, and saves both. Any save can be
 *    refused, and a turn stopped before it said anything saves no answer. A
 *    question sent while the last answer is being saved waits.
 *  - The reader asks the last question again, deletes a question with its
 *    answer, undoes that, saves again what was refused, or leaves the book and
 *    comes back.
 *  - Another device's messages, and its deletions, are merged into the store,
 *    which tells the screen to read again.
 *  - The agent and plugins read the conversation too, whenever they like.
 *
 * Order within the transcript, the text of a message and the marks on it are
 * left out: a mark is its own event and goes with its message in the store.
 * The same rules, with the order, run over the code itself in
 * useBookConversation.interleaving.test.tsx.
 */
module bookConversation {
  /** A save removes the messages its turn replaced. Otherwise it removes
   *  whatever the store was last seen to hold and the screen does not. */
  const REMOVES_REPLACED: bool
  /** A save appends only what the store was never seen to hold. Otherwise
   *  whatever it was not seen to hold at the last read. */
  const APPENDS_NEW: bool
  /** While a turn runs, every screen shows the transcript it was asked on, and
   *  what it said once it ends. Otherwise only the one that sent it does. */
  const SHOWS_TURN: bool
  /** A question that waits is asked whatever changed meanwhile. Otherwise only
   *  on the very transcript it was asked on. */
  const KEEPS_WAITING: bool
  /** A deletion takes the messages off the screen, out of the running turn and
   *  out of what is still unsaved. Otherwise only out of the store. */
  const DELETES_EVERYWHERE: bool
  /** A failed turn whose failure could not be saved is kept as unsaved too. */
  const KEEPS_FAILED: bool
  /** A change in the store is read once the last save has settled too, not only
   *  once the turn is over. */
  const READS_SETTLED: bool
  /** A read that a save here, or a change merged in, overtook is made again. */
  const REREADS: bool

  /** Turns, refused saves, other devices' changes and the reader's other
   *  actions a run may have. */
  const TURNS: int
  const FAULTS: int
  const PEERS: int
  const ACTS: int

  /** A question, and what answers it, by the turn: turn 0 is there from the
   *  start. Asking again gives a new answer to the same question. */
  type Turn = {
    /** "none", "asking" (the question is being saved), "answering", or
     *  "saving" (the answer is on screen, the turn over, its save out). */
    at: str,
    question: int,
    answer: int,
    /** The transcript with the question, and with the answer once it ended. */
    said: Set[int],
    /** This screen sent it, and has not been left since. */
    own: bool,
    failed: bool,
  }
  /** "out", then "back" with what the store held, then on screen. */
  type Read = { at: str, rows: Set[int] }

  def answerOf(turn: int): int = 10 + turn
  val PEER = 20

  // The store, and what this app remembers of it.
  var stored: Set[int]
  /** Messages with a removal in the log. */
  var tombs: Set[int]
  /** What the last read or save found there, and everything ever found there. */
  var baseline: Set[int]
  var known: Set[int]
  /** Deleted here beside the chat: never saved again. */
  var retired: Set[int]
  /** Replaced by a turn, and not yet removed from the store by a save. */
  var replaced: Set[int]
  /** The last deletion, until it is undone: what was deleted, and what of it
   *  the store or a turn still had then, which undoing puts back. */
  var undo: { gone: Set[int], back: Set[int] }

  // The screen.
  var messages: Set[int]
  var opening: Read
  var reload: Read
  /** The store changed and the screen has not read it since. */
  var stale: bool
  var unsaved: Set[int]

  var turn: Turn
  /** The question that waits for the last save, and the transcript it was asked on. */
  var waiting: { question: int, on: Set[int] }
  /** The question of each answer. */
  var asked: int -> int

  // What the reader did, to compare with.
  /** Deleted, asked again, or deleted on the other device. */
  var unwanted: Set[int]
  /** Questions the conversation took. */
  var taken: Set[int]
  /** A removed message was appended again. */
  var revived: bool

  var turns: int
  var faults: int
  var peers: int
  var acts: int

  val idle: Turn = { at: "none", question: 0, answer: 0, said: Set(), own: false, failed: false }
  val nobody = { question: 0, on: Set() }
  val nothing = { gone: Set(), back: Set() }
  val noRead: Read = { at: "rest", rows: Set() }

  /** The transcript a read finds: an answer whose question is gone is no part
   *  of it (`TRANSCRIPT` in crates/store/src/storage/chat.rs). */
  val readable: Set[int] =
    stored.filter(m => asked.keys().contains(m) implies stored.contains(asked.get(m)))

  val running = turn.at == "asking" or turn.at == "answering"
  /** Nothing in flight: `ConversationRuntime.canStart`. */
  val free = turn.at == "none"
  val loading = opening.at != "rest"
  val visible: Set[int] =
    if (unsaved != Set()) unsaved
    else if (SHOWS_TURN and running) turn.said
    else messages
  val holding = (if (READS_SETTLED) not(free) else running) or unsaved != Set()

  action init = all {
    stored' = Set(1, 11), tombs' = Set(), baseline' = Set(1, 11), known' = Set(1, 11),
    retired' = Set(), replaced' = Set(), undo' = nothing,
    messages' = Set(1, 11), opening' = noRead, reload' = noRead, stale' = false,
    unsaved' = Set(),
    turn' = idle, waiting' = nobody, asked' = Map(11 -> 1),
    unwanted' = Set(), taken' = Set(), revived' = false,
    turns' = 1, faults' = 0, peers' = 0, acts' = 0,
  }

  action sameStore = all {
    stored' = stored, tombs' = tombs, baseline' = baseline, known' = known, retired' = retired,
    replaced' = replaced, revived' = revived, undo' = undo,
  }
  action sameReads = all { opening' = opening, reload' = reload, stale' = stale }
  action sameWork = all { turn' = turn, waiting' = waiting, asked' = asked }
  action sameWishes = all { unwanted' = unwanted, taken' = taken }
  action sameLimits = all { turns' = turns, faults' = faults, peers' = peers, acts' = acts }

  /** `saveConversation`, when the store takes it. */
  action saves(said, drop) = {
    val kept = said.exclude(retired)
    val gone = if (REMOVES_REPLACED) drop.intersect(known) else baseline.exclude(kept)
    val added = if (APPENDS_NEW) kept.exclude(known) else kept.exclude(baseline)
    all {
      stored' = stored.exclude(gone).union(added),
      tombs' = tombs.union(gone),
      revived' = (revived or added.intersect(tombs) != Set()),
      baseline' = kept,
      known' = known.union(kept),
      retired' = retired,
      replaced' = Set(),
      undo' = undo,
    }
  }

  /** The store changed: what was read before is read again. */
  def overtaken(read: Read): Read = if (REREADS and read.at == "back") { ...read, at: "out", rows: Set() } else read
  action wrote = all {
    opening' = overtaken(opening), reload' = overtaken(reload), stale' = stale,
  }

  /** The screen reads the store again, now or once it may. */
  action readsAgain(held) = all {
    stale' = true, reload' = if (held) noRead else { at: "out", rows: Set() }, opening' = overtaken(opening),
  }

  // ── A turn ────────────────────────────────────────────────────────────────

  /** `runTurn`: the question is on screen, and its save is out. */
  action starts(question, on, drop, own) = all {
    turn' = { at: "asking", question: question, answer: answerOf(turns + 1), said: on.union(Set(question)),
              own: own, failed: false },
    asked' = asked.put(answerOf(turns + 1), question),
    messages' = if (own) on.union(Set(question)) else messages,
    unsaved' = Set(),
    replaced' = replaced.union(drop),
    turns' = turns + 1,
  }
  action sameButReplaced = all {
    stored' = stored, tombs' = tombs, baseline' = baseline, known' = known, retired' = retired, revived' = revived,
    undo' = undo,
  }

  /** `send`. While the last answer is being saved the question waits. */
  action send = all {
    turns < TURNS, not(loading), not(running), waiting.question == 0,
    taken' = taken.union(Set(turns + 1)),
    if (free) all { starts(turns + 1, visible, Set(), true), waiting' = waiting }
    else all {
      waiting' = { question: turns + 1, on: visible },
      turn' = turn, asked' = asked, messages' = messages, unsaved' = unsaved, replaced' = replaced, turns' = turns,
    },
    sameButReplaced, sameReads, unwanted' = unwanted,
    faults' = faults, peers' = peers, acts' = acts,
  }
  /** The save settled, and the question that waited is asked, on what is on
   *  screen then: on what the last turn left while the book is not open. */
  action waited = all {
    waiting.question != 0, free,
    val on = (if (loading) waiting.on else visible).exclude(retired)
    if (KEEPS_WAITING or on == waiting.on)
      starts(waiting.question, on, Set(), not(loading))
    else all {
      turn' = turn, asked' = asked, messages' = messages, unsaved' = unsaved, replaced' = replaced, turns' = turns,
    },
    waiting' = nobody,
    sameButReplaced, sameReads, sameWishes,
    faults' = faults, peers' = peers, acts' = acts,
  }
  /** Retry or Regenerate: the last question again, in place of its answer. */
  action asksAgain = all {
    turns < TURNS, not(loading), free, waiting.question == 0,
    val questions = visible.filter(m => m < 10)
    all {
      questions != Set(),
      nondet question = oneOf(questions.filter(q => questions.forall(other => other <= q)))
      val drop = visible.filter(m => asked.keys().contains(m) and asked.get(m) == question)
      all { starts(question, visible.exclude(drop), drop, true), unwanted' = unwanted.union(drop) },
    },
    sameButReplaced, sameReads, waiting' = waiting, taken' = taken,
    faults' = faults, peers' = peers, acts' = acts,
  }

  action questionSaved = all {
    turn.at == "asking",
    turn' = { ...turn, at: "answering" },
    saves(turn.said, replaced),
    messages' = messages, unsaved' = unsaved, wrote,
    waiting' = waiting, asked' = asked, sameWishes, sameLimits,
  }
  /** Nothing is left to save of `said`: the store has had it all, and what it
   *  took the place of has left (`isStored`). */
  def settled(said: Set[int]): bool = said.subseteq(known) and replaced == Set()
  /** Stopped before it said anything: only the question was to be saved. */
  action stops(refused) = all {
    turn' = idle, messages' = turn.said, sameStore,
    val keeps = refused and not(settled(turn.said))
    all {
      unsaved' = if (keeps) turn.said else Set(),
      if (stale) readsAgain(keeps) else sameReads,
    },
    waiting' = waiting, asked' = asked, sameWishes,
  }
  action stopped = all { turn.at == "answering", stops(false), sameLimits }
  action stoppedRefused = all {
    turn.at == "asking", faults < FAULTS, stops(true),
    turns' = turns, faults' = faults + 1, peers' = peers, acts' = acts,
  }
  /** The turn ends: with an answer, or with the reason there is none (which
   *  is kept on this device, in the answer's place). */
  action ends(failed) = {
    val said = turn.said.union(Set(turn.answer))
    all {
      turn' = { ...turn, at: "saving", said: said, failed: failed },
      messages' = if (turn.own or SHOWS_TURN) said else messages,
      unsaved' = unsaved, sameStore, sameReads,
      waiting' = waiting, asked' = asked, sameWishes,
    }
  }
  action answers = all { turn.at == "answering", ends(false), sameLimits }
  action questionRefused = all {
    turn.at == "asking", faults < FAULTS, ends(true),
    turns' = turns, faults' = faults + 1, peers' = peers, acts' = acts,
  }
  /** The store changed meanwhile, or this screen could not show the turn. */
  val rereads = stale or not(SHOWS_TURN or turn.own)
  action answerSaved = all {
    turn.at == "saving",
    turn' = idle, saves(turn.said, replaced),
    messages' = messages, unsaved' = unsaved,
    if (rereads) readsAgain(false) else wrote,
    waiting' = waiting, asked' = asked, sameWishes, sameLimits,
  }
  action answerRefused = all {
    turn.at == "saving", faults < FAULTS,
    turn' = idle, sameStore,
    // Nothing to keep when the rest of it, once its messages were deleted, was saved before.
    val keeps = (KEEPS_FAILED or not(turn.failed)) and not(settled(turn.said))
    all {
      unsaved' = if (keeps) turn.said else Set(),
      messages' = messages,
      if (rereads) readsAgain(keeps) else sameReads,
    },
    waiting' = waiting, asked' = asked, sameWishes,
    turns' = turns, faults' = faults + 1, peers' = peers, acts' = acts,
  }
  /** `retrySave`: one step here, since nothing else starts until it settles. */
  action savesAgain = all {
    unsaved != Set(), free, waiting.question == 0,
    saves(unsaved, replaced), messages' = unsaved, unsaved' = Set(),
    if (stale) readsAgain(false) else wrote,
    sameWork, sameWishes, sameLimits,
  }

  // ── The reader's other actions ────────────────────────────────────────────

  /** Delete a question with its answers, not while it is being answered. The
   *  store's writes run one at a time, and a save leaves out what was deleted
   *  by the time it is its turn (`removeConversationMessages`). */
  action deletes = all {
    acts < ACTS, not(loading),
    nondet question = oneOf(visible.filter(m => m < 10))
    val exchange = visible.filter(m => m == question or (asked.keys().contains(m) and asked.get(m) == question))
    // With an answer that was replaced on screen, if no save could tell the store yet.
    val there = exchange.union(replaced).intersect(readable)
    def left(on: Set[int]): Set[int] = if (DELETES_EVERYWHERE) on.exclude(exchange) else on
    val held = if (unsaved != Set()) unsaved else if (not(free)) turn.said else Set()
    // What remains was all saved: nothing waits to be saved any more.
    val done = left(unsaved).subseteq(known.union(readable))
    all {
      not(running and question == turn.question),
      stored' = stored.exclude(there), tombs' = tombs.union(there), baseline' = readable.exclude(there),
      known' = known.union(readable),
      retired' = if (DELETES_EVERYWHERE or there != Set()) retired.union(exchange) else retired,
      replaced' = Set(), revived' = revived, unwanted' = unwanted.union(exchange),
      // What the store had, and what waits here and it never had.
      undo' = { gone: exchange, back: exchange.intersect(readable.union(held.exclude(known))) },
      messages' = left(messages), unsaved' = if (done) Set() else left(unsaved),
      turn' = { ...turn, said: left(turn.said) },
      readsAgain(not(free) or (unsaved != Set() and not(done))),
    },
    waiting' = waiting, asked' = asked, taken' = taken,
    turns' = turns, faults' = faults, peers' = peers, acts' = acts + 1,
  }

  /** Undo a deletion: what it took is in the store again, and in what a turn
   *  says or left unsaved, and may be saved as before (`restoreConversation`). */
  action undoes = all {
    acts < ACTS, undo != nothing,
    stored' = stored.union(undo.back), tombs' = tombs.exclude(undo.back),
    baseline' = readable.union(undo.back), known' = known.union(readable).union(undo.back),
    retired' = retired.exclude(undo.gone), unwanted' = unwanted.exclude(undo.back),
    replaced' = replaced, revived' = revived, undo' = nothing,
    // On screen at once, not only once it is read again: a question sent
    // before that would leave it out of the transcript it is asked on.
    messages' = if (loading) messages else messages.union(undo.back),
    unsaved' = if (unsaved != Set()) unsaved.union(undo.back) else unsaved,
    turn' = if (free) turn else { ...turn, said: turn.said.union(undo.back) },
    readsAgain(holding),
    waiting' = waiting, asked' = asked, taken' = taken,
    turns' = turns, faults' = faults, peers' = peers, acts' = acts + 1,
  }

  /** Leave the book and open it again: the turn goes on without its screen. */
  action reopens = all {
    acts < ACTS,
    messages' = Set(), unsaved' = unsaved, turn' = { ...turn, own: false },
    opening' = { at: "out", rows: Set() }, reload' = noRead, stale' = false,
    sameStore, waiting' = waiting, asked' = asked, sameWishes,
    turns' = turns, faults' = faults, peers' = peers, acts' = acts + 1,
  }

  // ── Reads ─────────────────────────────────────────────────────────────────

  action sameDesk = all { messages' = messages, unsaved' = unsaved, sameWork, sameWishes, sameLimits }
  action openingReads = all {
    opening.at == "out", opening' = { ...opening, at: "back", rows: readable },
    reload' = reload, stale' = stale, sameStore, sameDesk,
  }
  action reloadReads = all {
    reload.at == "out", reload' = { ...reload, at: "back", rows: readable },
    opening' = opening, stale' = stale, sameStore, sameDesk,
  }
  action found(rows) = all {
    baseline' = rows, known' = known.union(rows),
    stored' = stored, tombs' = tombs, retired' = retired, replaced' = replaced, revived' = revived, undo' = undo,
  }
  action opened = all {
    opening.at == "back", found(opening.rows),
    // What a turn said, until it is saved, is on screen instead, and the store is read again after it.
    messages' = if (SHOWS_TURN and not(free)) turn.said else opening.rows,
    opening' = noRead, reload' = reload, stale' = (stale or (READS_SETTLED and holding)),
    unsaved' = unsaved, sameWork, sameWishes, sameLimits,
  }
  action reloaded = all {
    reload.at == "back", found(reload.rows),
    if (holding) all { messages' = messages, stale' = stale } else all { messages' = reload.rows, stale' = false },
    reload' = noRead, opening' = opening,
    unsaved' = unsaved, sameWork, sameWishes, sameLimits,
  }
  /** The agent takes up the thread, looks something up in it, or a plugin does. */
  action readsElsewhere = all { baseline != readable, found(readable), sameReads, sameDesk }

  // ── The other device ──────────────────────────────────────────────────────

  action merged = all {
    readsAgain(holding), messages' = messages, unsaved' = unsaved, sameWork, taken' = taken,
    baseline' = baseline, known' = known, retired' = retired, replaced' = replaced, revived' = revived, undo' = undo,
    turns' = turns, faults' = faults, peers' = peers + 1, acts' = acts,
  }
  action peerSays = all {
    peers < PEERS, not(stored.union(tombs).contains(PEER)),
    stored' = stored.union(Set(PEER)), tombs' = tombs, unwanted' = unwanted, merged,
  }
  action peerDeletes = all {
    peers < PEERS,
    // Its own message, or the exchange both have had from the start.
    nondet gone = oneOf(Set(Set(PEER), Set(1, 11)))
    all {
      gone.intersect(stored) != Set(),
      stored' = stored.exclude(gone), tombs' = tombs.union(gone.intersect(stored)), unwanted' = unwanted.union(gone),
    },
    merged,
  }

  action step = any {
    send, waited, asksAgain, questionSaved, questionRefused, stopped, stoppedRefused,
    answers, answerSaved, answerRefused, savesAgain,
    deletes, undoes, reopens,
    openingReads, reloadReads, opened, reloaded, readsElsewhere,
    peerSays, peerDeletes,
  }

  // ── What must be true ─────────────────────────────────────────────────────

  val atRest = turn.at == "none" and waiting.question == 0 and not(loading)
    and reload.at == "rest"

  /** Only what someone wanted gone is removed. */
  val losesNothing = tombs.subseteq(unwanted)
  /** What was removed stays removed, unless that is undone, and what the reader deleted goes. */
  val staysDeleted = not(revived) and visible.intersect(retired) == Set()
  /** Every question the conversation took is on screen, unless it was deleted. */
  val answersAll = (atRest implies taken.exclude(unwanted).subseteq(visible))
  /** The question being answered is on screen. */
  val answersInPlace = (running and not(loading)) implies visible.contains(turn.question)
  /** With nothing under way, the screen shows what is stored. */
  val showsStored = (atRest and unsaved == Set()) implies (messages == readable and not(stale))
  val safe = losesNothing and staysDeleted and answersAll and answersInPlace and showsStored
}

module holds {
  import bookConversation(REMOVES_REPLACED = true, APPENDS_NEW = true, SHOWS_TURN = true, KEEPS_WAITING = true, DELETES_EVERYWHERE = true,
    KEEPS_FAILED = true, READS_SETTLED = true, REREADS = true,
    TURNS = 4, FAULTS = 2, PEERS = 2, ACTS = 2).*
}
module holdsDeep {
  import bookConversation(REMOVES_REPLACED = true, APPENDS_NEW = true, SHOWS_TURN = true, KEEPS_WAITING = true, DELETES_EVERYWHERE = true,
    KEEPS_FAILED = true, READS_SETTLED = true, REREADS = true,
    TURNS = 5, FAULTS = 2, PEERS = 2, ACTS = 3).*
}
module withRemovalsByDifference {
  import bookConversation(REMOVES_REPLACED = false, APPENDS_NEW = true, SHOWS_TURN = true, KEEPS_WAITING = true, DELETES_EVERYWHERE = true,
    KEEPS_FAILED = true, READS_SETTLED = true, REREADS = true,
    TURNS = 3, FAULTS = 1, PEERS = 1, ACTS = 1).*
}
module withAppendsByDifference {
  import bookConversation(REMOVES_REPLACED = true, APPENDS_NEW = false, SHOWS_TURN = true, KEEPS_WAITING = true, DELETES_EVERYWHERE = true,
    KEEPS_FAILED = true, READS_SETTLED = true, REREADS = true,
    TURNS = 3, FAULTS = 1, PEERS = 1, ACTS = 1).*
}
module withoutTheTurnShown {
  import bookConversation(REMOVES_REPLACED = true, APPENDS_NEW = true, SHOWS_TURN = false, KEEPS_WAITING = true, DELETES_EVERYWHERE = true,
    KEEPS_FAILED = true, READS_SETTLED = true, REREADS = true,
    TURNS = 3, FAULTS = 1, PEERS = 1, ACTS = 1).*
}
module withoutKeepingTheWaiting {
  import bookConversation(REMOVES_REPLACED = true, APPENDS_NEW = true, SHOWS_TURN = true, KEEPS_WAITING = false, DELETES_EVERYWHERE = true,
    KEEPS_FAILED = true, READS_SETTLED = true, REREADS = true,
    TURNS = 3, FAULTS = 1, PEERS = 1, ACTS = 1).*
}
module withDeletionsInTheStoreOnly {
  import bookConversation(REMOVES_REPLACED = true, APPENDS_NEW = true, SHOWS_TURN = true, KEEPS_WAITING = true, DELETES_EVERYWHERE = false,
    KEEPS_FAILED = true, READS_SETTLED = true, REREADS = true,
    TURNS = 3, FAULTS = 1, PEERS = 1, ACTS = 1).*
}
module withoutKeepingFailedTurns {
  import bookConversation(REMOVES_REPLACED = true, APPENDS_NEW = true, SHOWS_TURN = true, KEEPS_WAITING = true, DELETES_EVERYWHERE = true,
    KEEPS_FAILED = false, READS_SETTLED = true, REREADS = true,
    TURNS = 3, FAULTS = 2, PEERS = 1, ACTS = 1).*
}
module withReadsDuringSaves {
  import bookConversation(REMOVES_REPLACED = true, APPENDS_NEW = true, SHOWS_TURN = true, KEEPS_WAITING = true, DELETES_EVERYWHERE = true,
    KEEPS_FAILED = true, READS_SETTLED = false, REREADS = true,
    TURNS = 3, FAULTS = 1, PEERS = 1, ACTS = 1).*
}
module withoutReadingAgain {
  import bookConversation(REMOVES_REPLACED = true, APPENDS_NEW = true, SHOWS_TURN = true, KEEPS_WAITING = true, DELETES_EVERYWHERE = true,
    KEEPS_FAILED = true, READS_SETTLED = true, REREADS = false,
    TURNS = 3, FAULTS = 1, PEERS = 1, ACTS = 1).*
}
