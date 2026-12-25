/**
 * What the sync indicator says (apps/web/src/platform/sync/sync-scheduler.ts,
 * `setStatus`). Cycles and downloads run side by side, and signing out waits
 * for neither: each reports when it ends, in any order.
 *
 * Once nothing runs, the indicator shows how the last cycle of the current
 * connection ended, or that sync is off.
 */
module syncStatus {
  /** A download gives the indicator back to what was last settled, not to
   *  what it found when it began. */
  const SETTLED: bool
  /** Work of a connection that has ended reports nothing. */
  const SCOPED: bool

  val DOWNLOADS = Set(1, 2)

  var shown: str
  /** What a download would restore. */
  var settled: str
  /** What should be shown when nothing runs. */
  var truth: str
  /** The connection each running piece of work began on; 0: not running. */
  var cycle: int
  var downloads: int -> { on: int, found: str }
  var connection: int
  var steps: int

  action init = all {
    shown' = "idle", settled' = "idle", truth' = "idle", cycle' = 0,
    downloads' = DOWNLOADS.mapBy(_ => { on: 0, found: "" }), connection' = 1, steps' = 0,
  }

  def downloading(all_: int -> { on: int, found: str }): bool = DOWNLOADS.exists(d => all_.get(d).on != 0)

  action cycleBegins = all {
    cycle == 0, connection > 0, steps < 4, steps' = steps + 1,
    cycle' = connection, shown' = "syncing",
    settled' = settled, truth' = truth, downloads' = downloads, connection' = connection,
  }
  action cycleEnds = all {
    cycle != 0, cycle' = 0,
    nondet outcome = oneOf(Set("idle", "error", "signed-out"))
    val current = cycle == connection
    all {
      truth' = if (current) outcome else truth,
      shown' = if (SCOPED and not(current)) shown else outcome,
      settled' = if (SCOPED and not(current)) settled else outcome,
    },
    downloads' = downloads, connection' = connection, steps' = steps,
  }

  action downloadBegins(d) = all {
    downloads.get(d).on == 0, connection > 0, steps < 4, steps' = steps + 1,
    downloads' = downloads.set(d, { on: connection, found: shown }), shown' = "syncing",
    settled' = settled, truth' = truth, cycle' = cycle, connection' = connection,
  }
  action downloadEnds(d) = all {
    downloads.get(d).on != 0,
    val rest = downloads.set(d, { on: 0, found: "" })
    val current = downloads.get(d).on == connection
    all {
      downloads' = rest,
      shown' =
        if (SCOPED and not(current)) shown
        else if (not(SETTLED)) { if (downloads.get(d).found == "syncing") shown else downloads.get(d).found }
        else if (cycle == connection or downloading(rest)) shown
        else settled,
    },
    settled' = settled, truth' = truth, cycle' = cycle, connection' = connection, steps' = steps,
  }

  action signOut = all {
    connection == 1, connection' = -1,
    shown' = "off", settled' = "off", truth' = "off",
    cycle' = cycle, downloads' = downloads, steps' = steps,
  }

  action step = any {
    cycleBegins, cycleEnds, signOut,
    { nondet d = oneOf(DOWNLOADS) any { downloadBegins(d), downloadEnds(d) } },
  }

  val safe = (cycle == 0 and not(downloading(downloads))) implies shown == truth
}

module holds { import syncStatus(SETTLED = true, SCOPED = true).* }
module withoutSettled { import syncStatus(SETTLED = false, SCOPED = true).* }
module withoutScope { import syncStatus(SETTLED = true, SCOPED = false).* }
