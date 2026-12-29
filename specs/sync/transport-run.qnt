/**
 * One Sync now on a transport (apps/web/src/platform/sync/sync-run.ts and
 * `carryOnTransportRun` in sync-scheduler.ts). Nothing but the reader starts a
 * sync here, so the one they start has to finish: it takes the outbox a batch
 * at a time, round after round, and waits when the server stops answering
 * partway. Books are imported, the server fails some files or a whole round,
 * the reader presses again and changes the connection at any moment.
 *
 * It never says it is done while files it saw are still here, never gives up
 * on a server that took some of them before it has waited its whole series,
 * counts each file once, and no round runs that nobody asked for.
 */
module transportRun {
  /** A round that left files behind its batch is followed by another. */
  const CONTINUES: bool
  /** A server that stops answering partway is asked again later. */
  const WAITS: bool
  /** Sync now during a wait takes the wait's place. */
  const TAKES_OVER: bool
  /** A run ends with its connection. */
  const SCOPED: bool
  /** What failed for now stays out of the count of files done. */
  const COUNTS_FINISHED: bool

  val BATCH = 2
  val SERIES = 2

  /** Files waiting that a round has seen, and files imported since. */
  var queue: int
  var fresh: int
  var imported: int
  /** Files on the server from this run, and the count the reader sees. */
  var sent: int
  var counted: int
  /** "off", "round", "next" (another at once) or "wait". */
  var phase: str
  var advanced: bool
  var waits: int
  /** A wait's timer still pending: the connection it was set on; 0: none. */
  var timer: int
  var connection: int
  /** The connection the running sync was asked for on; 0: none is. */
  var asked: int
  var shown: str
  /** The last round had files fail. */
  var someFailed: bool
  var unasked: bool
  var presses: int

  action init = all {
    queue' = 0, fresh' = 3, imported' = 3, sent' = 0, counted' = 0,
    phase' = "off", advanced' = false, waits' = 0, timer' = 0, connection' = 1,
    asked' = 0, shown' = "idle", someFailed' = false, unasked' = false, presses' = 0,
  }

  action sameFiles = all { queue' = queue, fresh' = fresh, imported' = imported, sent' = sent, counted' = counted }
  action sameRun = all { phase' = phase, advanced' = advanced, waits' = waits, asked' = asked, shown' = shown, someFailed' = someFailed }

  action imports = all {
    imported < 5, imported' = imported + 1, fresh' = fresh + 1,
    queue' = queue, sent' = sent, counted' = counted,
    sameRun, timer' = timer, connection' = connection, unasked' = unasked, presses' = presses,
  }

  /** A round reads the outbox: what came in since is in it. */
  action begins = all {
    queue' = queue + fresh, fresh' = 0, imported' = imported,
    phase' = "round", shown' = "syncing", someFailed' = false,
    connection' = connection,
  }

  action press = all {
    presses < 3, presses' = presses + 1,
    if (phase == "off") all {
      begins, sent' = 0, counted' = 0, advanced' = false, waits' = 0,
      asked' = connection, timer' = timer, unasked' = unasked,
    }
    else if (phase == "wait") all {
      begins, sent' = sent, counted' = counted, advanced' = advanced, waits' = waits,
      asked' = asked, timer' = if (TAKES_OVER) 0 else timer, unasked' = unasked,
    }
    else all {
      sameFiles, sameRun, timer' = timer, connection' = connection, unasked' = unasked,
    }
  }

  /** The run's own next round, or a wait that is over. */
  action carriesOn = all {
    phase == "next",
    begins, sent' = sent, counted' = counted, advanced' = advanced, waits' = waits,
    asked' = asked, timer' = timer, unasked' = (unasked or asked != connection), presses' = presses,
  }
  action elapses = all {
    timer != 0, timer' = 0, presses' = presses,
    if (phase == "round" or phase == "next" or (SCOPED and timer != connection)) all {
      sameFiles, sameRun, connection' = connection, unasked' = unasked,
    }
    else all {
      begins, sent' = sent, counted' = counted, advanced' = advanced, waits' = waits,
      asked' = asked, unasked' = (unasked or asked != connection),
    }
  }

  /** `took` files of the batch land; the rest fail for now. */
  action ends = all {
    phase == "round",
    val batch = if (queue < BATCH) queue else BATCH
    nondet took = oneOf(0.to(batch))
    nondet down = oneOf(Set(true, false))
    val again = not(down) and batch == BATCH and took > 0
    val interrupted = down or took < batch
    val moved = advanced or took > 0
    val spent = if (took > 0) 0 else waits
    all {
      queue' = queue - took, sent' = sent + took, fresh' = fresh, imported' = imported,
      counted' = counted + (if (COUNTS_FINISHED) took else batch),
      someFailed' = interrupted, advanced' = moved,
      connection' = connection, unasked' = unasked, presses' = presses,
      if (SCOPED and asked != connection) all {
        phase' = "off", shown' = "off", asked' = 0, waits' = spent, timer' = timer,
      }
      else if (CONTINUES and again) all {
        phase' = "next", shown' = "syncing", asked' = asked, waits' = spent, timer' = timer,
      }
      else if (WAITS and interrupted and moved and spent < SERIES) all {
        phase' = "wait", shown' = "syncing", asked' = asked, waits' = spent + 1, timer' = connection,
      }
      else all {
        phase' = "off", shown' = if (down) "error" else "idle", asked' = 0, waits' = spent, timer' = timer,
      },
    },
  }

  /** The reader disconnects, or connects to another server. */
  action reconnects = all {
    connection == 1, connection' = 2,
    sameFiles, advanced' = advanced, waits' = waits, asked' = asked, timer' = timer,
    someFailed' = someFailed, unasked' = unasked, presses' = presses,
    if (SCOPED and phase != "round") all { phase' = "off", shown' = "off" }
    else all { phase' = phase, shown' = shown },
  }

  action step = any { imports, press, carriesOn, elapses, ends, reconnects }

  /** "Idle" with files the last round saw still here: only when they failed. */
  val finishes = (shown == "idle" and queue > 0) implies someFailed
  val waitsItsSeries =
    (phase == "off" and Set("idle", "error").contains(shown) and advanced and queue > 0) implies waits == SERIES
  val countsOnce = counted == sent

  val safe = finishes and waitsItsSeries and countsOnce and not(unasked)
}

module holds {
  import transportRun(CONTINUES = true, WAITS = true, TAKES_OVER = true, SCOPED = true, COUNTS_FINISHED = true).*
}
/** Eight files per press: what WebDAV did before. */
module withoutContinuing {
  import transportRun(CONTINUES = false, WAITS = true, TAKES_OVER = true, SCOPED = true, COUNTS_FINISHED = true).*
}
module withoutWaiting {
  import transportRun(CONTINUES = true, WAITS = false, TAKES_OVER = true, SCOPED = true, COUNTS_FINISHED = true).*
}
module withoutTakingOver {
  import transportRun(CONTINUES = true, WAITS = true, TAKES_OVER = false, SCOPED = true, COUNTS_FINISHED = true).*
}
module withoutScope {
  import transportRun(CONTINUES = true, WAITS = true, TAKES_OVER = true, SCOPED = false, COUNTS_FINISHED = true).*
}
module withoutCountingFinished {
  import transportRun(CONTINUES = true, WAITS = true, TAKES_OVER = true, SCOPED = true, COUNTS_FINISHED = false).*
}
