/**
 * Deleting an account while another of its devices is still uploading
 * (apps/relay/src/router.ts, DELETE /v1/account). A request is authenticated
 * once, when it arrives; what it stores can land after the wipe.
 *
 *  - The deletion wipes the mailbox and the shelf, then forgets the account.
 *  - An upload stores a blob; a push appends events. Both were let in before.
 *
 * Nothing of a deleted account may stay on the relay.
 */
module accountDeletion {
  /** A wiped mailbox stays closed: an append after the wipe is refused. */
  const CLOSES: bool
  /** The shelf is wiped again once the account is forgotten, and an upload
   *  that finds its account gone removes what it stored. */
  const LOOKS_AGAIN: bool

  var account: bool
  var closed: bool
  var events: bool
  var blob: bool
  var deletion: str
  var upload: str
  var push: str

  action init = all {
    account' = true, closed' = false, events' = true, blob' = true,
    deletion' = "new", upload' = "in", push' = "in",
  }

  action wipeMailbox = all {
    deletion == "new", deletion' = "mailbox",
    events' = false, closed' = CLOSES,
    account' = account, blob' = blob, upload' = upload, push' = push,
  }
  action wipeShelf = all {
    deletion == "mailbox", deletion' = "shelf",
    blob' = false,
    account' = account, closed' = closed, events' = events, upload' = upload, push' = push,
  }
  action forget = all {
    deletion == "shelf", deletion' = if (LOOKS_AGAIN) "forgotten" else "done",
    account' = false,
    closed' = closed, events' = events, blob' = blob, upload' = upload, push' = push,
  }
  action wipeAgain = all {
    deletion == "forgotten", deletion' = "done",
    blob' = false,
    account' = account, closed' = closed, events' = events, upload' = upload, push' = push,
  }

  action store = all {
    upload == "in", upload' = if (LOOKS_AGAIN) "stored" else "done",
    blob' = true,
    account' = account, closed' = closed, events' = events, deletion' = deletion, push' = push,
  }
  action lookAgain = all {
    upload == "stored", upload' = "done",
    blob' = (blob and account),
    account' = account, closed' = closed, events' = events, deletion' = deletion, push' = push,
  }

  action land = all {
    push == "in", push' = "done",
    events' = (events or not(closed)),
    account' = account, closed' = closed, blob' = blob, deletion' = deletion, upload' = upload,
  }

  action step = any { wipeMailbox, wipeShelf, forget, wipeAgain, store, lookAgain, land }

  val safe = (deletion == "done" and upload == "done" and push == "done") implies not(events or blob)
}

module holds { import accountDeletion(CLOSES = true, LOOKS_AGAIN = true).* }
module withoutClosing { import accountDeletion(CLOSES = false, LOOKS_AGAIN = true).* }
module withoutSecondLook { import accountDeletion(CLOSES = true, LOOKS_AGAIN = false).* }
