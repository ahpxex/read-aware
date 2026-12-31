import { expect, test } from "bun:test";
import { accessPageDwid, challengeSeed, isChallengeHtml, solveChallenge } from "../src/challenge";
import { asciiBytes, sha1Bytes } from "../src/sha1";

const hex = (bytes: Uint8Array) => [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");

test("SHA-1 matches the standard vectors", () => {
  expect(hex(sha1Bytes(asciiBytes("")))).toBe("da39a3ee5e6b4b0d3255bfef95601890afd80709");
  expect(hex(sha1Bytes(asciiBytes("abc")))).toBe("a9993e364706816aba3e25717850c26c9cd0d89d");
  expect(hex(sha1Bytes(asciiBytes("The quick brown fox jumps over the lazy dog")))).toBe(
    "2fd4e1c67a2d28fced849ee1bb76e7391b93eb12",
  );
  // Multi-block input: 56 bytes forces an extra padding block.
  expect(hex(sha1Bytes(asciiBytes("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq")))).toBe(
    "84983e441c3bd26ebaae4aa1f95129e5e54670f1",
  );
});

test("the DiamWall proof-of-work seed is found and solved", () => {
  const html = `<script>const a0_0x2a54=['804B4F81233BAE78349248C9A7849DF86F4A6A04','c_token=','array'];</script><title>Checking your browser ...</title>`;
  expect(challengeSeed(html)).toBe("804B4F81233BAE78349248C9A7849DF86F4A6A04");
  expect(isChallengeHtml(html)).toBe(true);
  const solution = solveChallenge(html);
  expect(solution.seed).toBe("804B4F81233BAE78349248C9A7849DF86F4A6A0412765".slice(0, 40));
  expect(solution.token).toBe("804B4F81233BAE78349248C9A7849DF86F4A6A0412765");
  expect(solution.iterations).toBe(12765);
  expect(solution.elapsedSeconds).toBeGreaterThan(0);
  expect(isChallengeHtml("<html><body>a normal page</body></html>")).toBe(false);
  expect(() => solveChallenge("<html>no seed</html>")).toThrow();
});

test("a 517 access page names the dwid cookie", () => {
  expect(
    accessPageDwid('<script>document.cookie="dwid=469a3f98948ee476cda803d449b5d4c9; path=/; domain=..."</script>'),
  ).toBe("469a3f98948ee476cda803d449b5d4c9");
  expect(accessPageDwid("<html>no cookie</html>")).toBeNull();
});
