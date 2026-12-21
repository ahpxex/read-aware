/**
 * A provider's failure text, with the credential the request carried taken
 * out. Providers echo what they were sent: OpenAI names the rejected key
 * (partly masked), gateways and proxies quote the `Authorization` header or
 * the whole request. That text becomes the turn's `AppError` message, which
 * the host logs and stores with the failed turn; it must not carry the key.
 *
 * What counts as the credential: the whole secret, any token that holds a run
 * of `PARTIAL_RUN` of its characters (an echo that masks only part of it), and
 * the value of an authentication header or a bearer token whatever it is.
 */

const REDACTED = "<redacted>";

/**
 * The shortest run of a secret's characters that marks a token as an echo of
 * it. Long enough that ordinary words and ids do not match by chance, short
 * enough to catch a key that is shown with its middle masked.
 */
const PARTIAL_RUN = 8;

/** A token of failure text: a run of characters that is not whitespace, a quote or a bracket. */
const TOKEN = /[^\s"'`,;()<>[\]{}]+/g;

/**
 * An authentication header and its value, as headers, JSON or a query string
 * quote it, or a bearer/basic token on its own.
 */
const AUTH_HEADER =
  /\b((?:proxy-)?authorization|x-api-key|api[-_]?key|x-goog-api-key|x-subscription-token)(["']?\s*[:=]\s*["']?)((?:bearer|basic)\s+)?[^\s"',;&}]+/gi;
const BEARER = /\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]+/gi;

/** `text` with every credential in `secrets` and every authentication header value redacted. */
export function redactCredentials(text: string, secrets: readonly string[]): string {
  let redacted = text.replace(AUTH_HEADER, `$1$2$3${REDACTED}`).replace(BEARER, `$1 ${REDACTED}`);
  for (const secret of new Set(secrets.map((value) => value.trim()).filter(Boolean))) {
    redacted = redacted.split(secret).join(REDACTED);
    const run = Math.min(PARTIAL_RUN, secret.length);
    const runs = new Set<string>();
    for (let start = 0; start + run <= secret.length; start += 1) runs.add(secret.slice(start, start + run));
    redacted = redacted.replace(TOKEN, (token) => (holdsRun(token, runs, run) ? REDACTED : token));
  }
  return redacted;
}

function holdsRun(token: string, runs: ReadonlySet<string>, run: number): boolean {
  for (let start = 0; start + run <= token.length; start += 1)
    if (runs.has(token.slice(start, start + run))) return true;
  return false;
}
