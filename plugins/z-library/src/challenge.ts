/**
 * DiamWall, the protection in front of Z-Library, answers a first request with
 * a 307 that sets `__diamwall` and then with a 503 page whose script searches
 * for `i` such that the SHA-1 of `<seed><i>` has bytes 8 and 9 equal to 0xb0
 * and 0x0b. Solving it in the Worker sets the `c_token` and `c_time` cookies
 * the next request needs.
 */

import { asciiBytes, sha1Bytes } from "./sha1";

/** A 40-character hex literal is the seed the obfuscated challenge script uses. */
export function challengeSeed(html: string): string | null {
  const match = /['"]([0-9a-fA-F]{40})['"]/.exec(html);
  return match?.[1] ?? null;
}

export function isChallengeHtml(html: string): boolean {
  return html.includes("Checking your browser") || (challengeSeed(html) !== null && html.includes("c_token"));
}

const TARGET_INDEX = 8;
const TARGET_FIRST = 0xb0;
const TARGET_SECOND = 0x0b;
const MAX_ITERATIONS = 2_000_000;

export type ChallengeSolution = {
  seed: string;
  /** The `c_token` cookie value: seed plus the winning counter. */
  token: string;
  iterations: number;
  elapsedSeconds: number;
};

const clock = () => (typeof performance !== "undefined" ? performance.now() : Date.now());

export function solveChallenge(html: string): ChallengeSolution {
  const seed = challengeSeed(html);
  if (!seed)
    throw Object.assign(new Error("No proof-of-work seed in the DiamWall challenge"), { code: "challenge-failed" });
  const prefix = asciiBytes(seed);
  const started = clock();
  // The buffer is reused: the seed is fixed and only the decimal counter changes.
  const buffer = new Uint8Array(prefix.length + 7);
  buffer.set(prefix);
  for (let counter = 0; counter < MAX_ITERATIONS; counter++) {
    const digits = String(counter);
    for (let index = 0; index < digits.length; index++) buffer[prefix.length + index] = digits.charCodeAt(index) & 0xff;
    const hash = sha1Bytes(buffer.subarray(0, prefix.length + digits.length));
    if (hash[TARGET_INDEX] === TARGET_FIRST && hash[TARGET_INDEX + 1] === TARGET_SECOND) {
      const elapsedSeconds = Math.max(0.001, (clock() - started) / 1000);
      return {
        seed,
        token: `${seed}${counter}`,
        iterations: counter,
        elapsedSeconds: Math.round(elapsedSeconds * 1000) / 1000,
      };
    }
  }
  throw Object.assign(new Error("DiamWall proof-of-work took too long"), { code: "challenge-failed" });
}

/** The `dwid` cookie the 517 access page writes through its inline script. */
export function accessPageDwid(html: string): string | null {
  return /dwid=([a-f0-9]{32})/.exec(html)?.[1] ?? null;
}
