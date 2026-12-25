/**
 * When cycles run (apps/web/src/platform/sync/sync-scheduler.ts). One runs at
 * a time: it reads the outbox and pushes, then pulls. Local writes and the
 * relay's doorbell ask for one at any moment, each after a short debounce.
 *
 * With nothing running and no timer pending, every write has been pushed and
 * every remote event pulled: no request may be answered by a cycle that was
 * already past the point where it would have seen the news.
 */
module scheduler {
  /** News that arrives during a cycle gets another one after it. */
  const FOLLOWS_UP: bool
  /** A follow-up shared by a push-only and a full request runs in full. */
  const MERGES_FULL: bool

  type Kind = str

  /** Local writes made, and how many of them the relay has. */
  var writes: int
  var pushed: int
  /** Remote events on the relay, and how many of them are here. */
  var remote: int
  var pulled: int
  /** Debounces and retry delays running, by the kind of cycle they ask for. */
  var timers: Set[Kind]
  /** The cycle: what it does, and how far it is. */
  var running: { kind: Kind, at: str }
  /** The queued follow-up: "none", "push" or "full". */
  var queued: Kind
  var failures: int

  val nothing = { kind: "none", at: "rest" }

  action init = all {
    writes' = 0, pushed' = 0, remote' = 0, pulled' = 0,
    timers' = Set("full"), running' = nothing, queued' = "none", failures' = 0,
  }

  action sameNews = all { writes' = writes, remote' = remote }
  action sameProgress = all { pushed' = pushed, pulled' = pulled }

  /** In the background a write asks for a push alone, at once; in front, for
   *  a full cycle after the debounce. */
  action write = all {
    writes < 2, writes' = writes + 1, remote' = remote,
    nondet kind = oneOf(Set("push", "full"))
    timers' = timers.union(Set(kind)),
    sameProgress, running' = running, queued' = queued, failures' = failures,
  }
  action ring = all {
    remote < 2, remote' = remote + 1, writes' = writes,
    timers' = timers.union(Set("full")),
    sameProgress, running' = running, queued' = queued, failures' = failures,
  }

  /** `admitCycle`. */
  action fires = all {
    timers != Set(),
    nondet kind = oneOf(timers)
    all {
      timers' = timers.exclude(Set(kind)),
      if (running.kind == "none") all { running' = { kind: kind, at: "push" }, queued' = queued }
      else all {
        running' = running,
        queued' =
          if (not(FOLLOWS_UP)) queued
          else if (queued == "none") kind
          else if (MERGES_FULL and kind == "full") "full"
          else queued,
      },
    },
    sameNews, sameProgress, failures' = failures,
  }

  action pushes = all {
    running.at == "push",
    pushed' = writes, pulled' = pulled,
    running' = { ...running, at: if (running.kind == "full") "pull" else "end" },
    sameNews, timers' = timers, queued' = queued, failures' = failures,
  }
  action pulls = all {
    running.at == "pull",
    pulled' = remote, pushed' = pushed,
    running' = { ...running, at: "end" },
    sameNews, timers' = timers, queued' = queued, failures' = failures,
  }

  /** `settled`: the follow-up starts in the same turn. */
  action hand = {
    if (queued == "none") all { running' = nothing, queued' = "none" }
    else all { running' = { kind: queued, at: "push" }, queued' = "none" }
  }
  action ends = all {
    running.at == "end", hand,
    sameNews, sameProgress, timers' = timers, failures' = failures,
  }
  /** A failed cycle of either kind is tried again in full, later. */
  action fails = all {
    failures < 2, running.at != "rest", failures' = failures + 1, hand,
    timers' = timers.union(Set("full")),
    sameNews, sameProgress,
  }

  action step = any { write, ring, fires, pushes, pulls, ends, fails }

  val safe = (running.kind == "none" and timers == Set()) implies (pushed == writes and pulled == remote)
}

module holds { import scheduler(FOLLOWS_UP = true, MERGES_FULL = true).* }
module withoutFollowUp { import scheduler(FOLLOWS_UP = false, MERGES_FULL = true).* }
module withoutMerging { import scheduler(FOLLOWS_UP = true, MERGES_FULL = false).* }
