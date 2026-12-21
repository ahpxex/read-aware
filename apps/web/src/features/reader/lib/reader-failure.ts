import type { ReaderLoadError } from "../hooks/useReaderSession";

/** Retry only transient failures. A dead sync session is fixed by signing in
 * again on the Account page. Missing source bytes, bytes sealed under a key
 * this account does not hold, or a sync service another service answers in
 * place of, need an import, not an endless retry loop. */
export function readerRecoveryAction(error: ReaderLoadError): "retry" | "import" | "account" | null {
  if (error.kind === "generic") return error.retryable ? "retry" : null;
  switch (error.reason) {
    case "unreachable":
      return "retry";
    case "no-sync":
    case "not-on-relay":
    // Another service answers on the sync service's address: asking again on
    // this network gets the same answer, so the file has to come another way.
    case "misdirected":
    // Sealed under another account's key or passphrase: nothing on this
    // device or its account opens it, so the file has to come another way.
    case "undecodable":
      return "import";
    case "unauthenticated":
      return "account";
  }
}
