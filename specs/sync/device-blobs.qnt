/**
 * What one device believes about one blob it holds (crates/store
 * `blob_sync_state`, driven by apps/web/src/platform/sync/sync-engine.ts and
 * blob-reclaim.ts). The sync cycle and a download run at the same time, and
 * the reader can replace or remove the file at any moment; the process can
 * die between any two store calls.
 *
 *  - The cycle: ask the relay about an unverified row, upload a pending one,
 *    record the answer, then read the deletion feed past its cursor.
 *  - A download: note where the device stands, read the relay's copy, land it
 *    as a file the relay is known to hold, in one transaction.
 *  - Another device deletes the relay's copy whenever it likes; the feed says
 *    so afterwards. The key stays in use here.
 *
 * `synced` means "the relay holds these very bytes": the device never sends
 * them again. Believing it wrongly loses the file for every other device.
 */
module deviceBlobs {
  /** The relay's answer (held, stored, refused) is recorded only for the
   *  bytes it was about. */
  const BY_CONTENT: bool
  /** A download lands only where no file is by then. */
  const FILLS_GAP: bool
  /** Deletions are applied in one transaction with the feed cursor, and a
   *  download is recorded as stored only if the feed has not moved since it
   *  began. */
  const WITH_CURSOR: bool

  /** 0: no bytes. */
  val CONTENTS = Set(1, 2)

  type Cycle = { at: str, content: int, held: bool, upto: int }
  type Download = { at: str, content: int, cursor: int }

  var file: int
  var state: str
  var cursor: int
  var shelf: int
  /** Deletions announced so far (the feed's last seq). */
  var feed: int
  var cycle: Cycle
  var download: Download
  /** The reader's own content has not reached the relay since it was chosen
   *  (what the check compares with; the device does not know it). */
  var unsent: bool
  var edits: int
  var deaths: int

  val resting: Cycle = { at: "rest", content: 0, held: false, upto: 0 }
  val none: Download = { at: "rest", content: 0, cursor: 0 }

  action init = all {
    file' = 0, state' = "none", cursor' = 0, shelf' = 0, feed' = 0,
    cycle' = resting, download' = none, unsent' = false, edits' = 0, deaths' = 0,
  }

  action sameDevice = all { file' = file, state' = state, cursor' = cursor }
  action sameRelay = all { shelf' = shelf, feed' = feed }
  action sameReader = unsent' = unsent
  action sameLimits = all { edits' = edits, deaths' = deaths }

  /** `register_blob_inner`: the outbox is decided by content. Bytes that owe
   *  a push go on owing it when they are chosen again; "pending" stands here
   *  for "failed" and "rejected" too. */
  def registered(old: int, was: str, content: int): str =
    if (old != content or was == "pending") "pending"
    else if (was == "synced") "synced"
    else "unverified"

  // ── The reader ────────────────────────────────────────────────────────────

  /** Import the file, choose another cover, restore a backup. */
  action write = all {
    edits < 3,
    nondet content = oneOf(CONTENTS)
    all {
      file' = content, state' = registered(file, state, content),
      unsent' = if (content == file) unsent else content != shelf,
    },
    cursor' = cursor, sameRelay, cycle' = cycle, download' = download, edits' = edits + 1, deaths' = deaths,
  }

  /** The local copy goes (freed, or removed and named again by another device). */
  action drop = all {
    edits < 3, file != 0,
    file' = 0, state' = "none", unsent' = false,
    cursor' = cursor, sameRelay, cycle' = cycle, download' = download, edits' = edits + 1, deaths' = deaths,
  }

  // ── The other device ──────────────────────────────────────────────────────

  action deletedElsewhere = all {
    shelf != 0, feed < 2,
    shelf' = 0, feed' = feed + 1,
    sameDevice, cycle' = cycle, download' = download, sameLimits,
    sameReader,
  }

  action uploadedElsewhere = all {
    shelf == 0, feed < 2,
    nondet content = oneOf(CONTENTS)
    all { shelf' = content, unsent' = (unsent and content != file) },
    feed' = feed, sameDevice, cycle' = cycle, download' = download, sameLimits,
  }

  // ── The cycle ─────────────────────────────────────────────────────────────

  /** Verify: HEAD the key, and settle a row that is still unverified. The
   *  real answer compares sizes, so it takes another cover of the very same
   *  size for this one; the model leaves that out, and the random histories
   *  (sync-model.test.ts), whose covers share one size, look for it. */
  action ask = all {
    cycle.at == "rest", state == "unverified",
    cycle' = { at: "answered", content: file, held: shelf == file, upto: 0 },
    sameDevice, sameRelay, download' = download, sameLimits,
    sameReader,
  }
  action resolve = all {
    cycle.at == "answered",
    state' =
      if (state != "unverified") state
      else if (not(cycle.held)) "pending"
      else if (BY_CONTENT and file != cycle.content) state
      else "synced",
    cycle' = { ...cycle, at: "feed" },
    file' = file, cursor' = cursor, sameRelay, download' = download, sameLimits,
    sameReader,
  }

  action beginUpload = all {
    cycle.at == "rest", state == "pending", file != 0,
    cycle' = { at: "put", content: file, held: false, upto: 0 },
    sameDevice, sameRelay, download' = download, sameLimits,
    sameReader,
  }
  /** `source.unchanged()` was asked just before; the bytes sent are the old
   *  ones when the file is replaced while they travel. */
  action send = all {
    cycle.at == "put",
    shelf' = cycle.content, feed' = feed,
    unsent' = (unsent and cycle.content != file),
    cycle' = { ...cycle, at: "mark" },
    sameDevice, download' = download, sameLimits,
  }
  action mark = all {
    cycle.at == "mark",
    state' = if (BY_CONTENT and file != cycle.content) state else "synced",
    cycle' = { ...cycle, at: "feed" },
    file' = file, cursor' = cursor, sameRelay, download' = download, sameLimits,
    sameReader,
  }

  action skip = all {
    cycle.at == "rest",
    cycle' = { ...cycle, at: "feed" },
    sameDevice, sameRelay, download' = download, sameLimits,
    sameReader,
  }
  action readFeed = all {
    cycle.at == "feed",
    cycle' = if (feed > cursor) { at: "apply", content: 0, held: false, upto: feed } else resting,
    sameDevice, sameRelay, download' = download, sameLimits,
    sameReader,
  }
  /** `sync_blobs_deleted_remotely`: rows believed stored are asked again. */
  action applyFeed = all {
    cycle.at == "apply",
    state' = if (state == "synced") "unverified" else state,
    cursor' = if (WITH_CURSOR) cycle.upto else cursor,
    cycle' = if (WITH_CURSOR) resting else { ...cycle, at: "advance" },
    file' = file, sameRelay, download' = download, sameLimits,
    sameReader,
  }
  action advance = all {
    cycle.at == "advance",
    cursor' = cycle.upto, cycle' = resting,
    file' = file, state' = state, sameRelay, download' = download, sameLimits,
    sameReader,
  }

  // ── A download ────────────────────────────────────────────────────────────

  /** The caller saw the file missing some time ago; it may be here by now. */
  action beginDownload = all {
    download.at == "rest",
    download' = { at: "get", content: 0, cursor: cursor },
    sameDevice, sameRelay, cycle' = cycle, sameLimits,
    sameReader,
  }
  action receive = all {
    download.at == "get",
    download' = if (shelf == 0) none else { ...download, at: "land", content: shelf },
    sameDevice, sameRelay, cycle' = cycle, sameLimits,
    sameReader,
  }
  action land = all {
    download.at == "land",
    if (FILLS_GAP and file != 0) all { file' = file, state' = state, unsent' = unsent }
    else all {
      file' = download.content,
      unsent' = unsent,
      state' = if (WITH_CURSOR and cursor != download.cursor) "unverified" else "synced",
    },
    download' = none,
    cursor' = cursor, sameRelay, cycle' = cycle, sameLimits,
  }

  /** The app quits or crashes: what was stored stays, nothing else does. */
  action die = all {
    deaths < 1, deaths' = deaths + 1,
    cycle' = resting, download' = none,
    sameDevice, sameRelay, edits' = edits,
    sameReader,
  }

  action step = any {
    write, drop, deletedElsewhere, uploadedElsewhere,
    ask, resolve, beginUpload, send, mark, skip, readFeed, applyFeed, advance,
    beginDownload, receive, land, die,
  }

  // ── What must hold ────────────────────────────────────────────────────────

  /** With nothing under way and the feed read, `synced` is true: the relay
   *  holds the key, and what the reader last chose here has reached it. (A
   *  later upload from another device may have replaced it there since.) */
  val quiet = cycle.at == "rest" and download.at == "rest" and cursor == feed
  val safe = (quiet and state == "synced") implies (file != 0 and shelf != 0 and not(unsent))
}

module holds {
  import deviceBlobs(BY_CONTENT = true, FILLS_GAP = true, WITH_CURSOR = true).*
}
module withoutContent {
  import deviceBlobs(BY_CONTENT = false, FILLS_GAP = true, WITH_CURSOR = true).*
}
module withoutGapCheck {
  import deviceBlobs(BY_CONTENT = true, FILLS_GAP = false, WITH_CURSOR = true).*
}
module withoutCursor {
  import deviceBlobs(BY_CONTENT = true, FILLS_GAP = true, WITH_CURSOR = false).*
}
