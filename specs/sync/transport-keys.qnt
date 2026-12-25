/**
 * Two first devices setting up the same empty WebDAV folder at once
 * (plugins/webdav-sync/src/transport.ts `putMetaIfAbsent`, used by
 * platform/sync/connect.ts). Each derives a key of its own (its own salt) and
 * tries to make it the folder's. Everything either device ever writes is
 * sealed under the key it ended up with, so both must end up with the same.
 *
 * Not every server honours `If-None-Match: *`: some overwrite. Moving a
 * finished file into place with `Overwrite: F` is refused by any server that
 * implements MOVE.
 */
module transportKeys {
  /** The key file is written aside and moved into place, never overwriting. */
  const MOVES: bool
  /** The server refuses a create-only PUT over an existing file. */
  const HONOURS_CREATE_ONLY: bool

  val DEVICES = Set(1, 2)

  /** Whose key the folder's key file holds; 0: none. */
  var file: int
  var at: int -> str
  /** The key each device seals with; 0: not connected. */
  var uses: int -> int

  action init = all { file' = 0, at' = DEVICES.mapBy(_ => "new"), uses' = DEVICES.mapBy(_ => 0) }

  action look(d) = all {
    at.get(d) == "new",
    at' = at.set(d, if (file == 0) "publish" else "done"),
    uses' = uses.set(d, file), file' = file,
  }
  action publish(d) = all {
    at.get(d) == "publish",
    val refused = file != 0 and (MOVES or HONOURS_CREATE_ONLY)
    all {
      file' = if (refused) file else d,
      at' = at.set(d, "read-back"),
    },
    uses' = uses,
  }
  /** Whoever's key stands is the folder's. */
  action readBack(d) = all {
    at.get(d) == "read-back",
    at' = at.set(d, "done"), uses' = uses.set(d, file), file' = file,
  }

  action step = { nondet d = oneOf(DEVICES) any { look(d), publish(d), readBack(d) } }

  val safe = DEVICES.forall(d => uses.get(d) != 0 implies uses.get(d) == file)
}

module holds { import transportKeys(MOVES = true, HONOURS_CREATE_ONLY = false).* }
module holdsWithoutMove { import transportKeys(MOVES = false, HONOURS_CREATE_ONLY = true).* }
module withoutMove { import transportKeys(MOVES = false, HONOURS_CREATE_ONLY = false).* }
