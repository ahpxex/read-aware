/** Structural AppError contract without a runtime dependency on the app bundle. */
export class UnsupportedEncryptionError extends Error {
  readonly code = "book/unsupported-encryption";
  readonly retryable = false;
  constructor(format: string, algorithm?: string) {
    super(`Unsupported ${format} encryption${algorithm ? ": " + algorithm : ""}`);
    this.name = "UnsupportedEncryptionError";
  }
}

/** The file is structurally malformed (damaged or truncated), not merely unsupported. */
export class BookParseError extends Error {
  readonly code = "book/parse-failed";
  readonly retryable = false;
  constructor(message: string) {
    super(message);
    this.name = "BookParseError";
  }
}

/** What an error says by its code, whichever side of the app it comes from: the file is damaged, and asking again changes nothing. */
export const isParseFailure = (error: unknown): boolean =>
  (error as { code?: unknown } | null)?.code === "book/parse-failed";

/** A page was waited for, and the reader went on to another before it was drawn. */
export class PageReplacedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PageReplacedError";
  }
}
