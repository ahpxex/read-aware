import type { ReaderLoadError } from "../hooks/useReaderSession";

/** Retry only transient failures. Authentication and decryption need a settings
 * change; missing source bytes, or a sync service another service answers in
 * place of, need an import, not an endless retry loop. */
export function readerRecoveryAction(error: ReaderLoadError): "retry" | "import" | "settings" | null {
  if (error.kind === "generic") return error.retryable ? "retry" : null;
  switch (error.reason) {
    case "unreachable":
      return "retry";
    case "no-sync":
    case "not-on-relay":
    // Another service answers on the sync service's address: asking again on
    // this network gets the same answer, so the file has to come another way.
    case "misdirected":
      return "import";
    case "unauthenticated":
    case "undecodable":
      return "settings";
  }
}
