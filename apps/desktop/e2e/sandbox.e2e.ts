/**
 * `bun run sandbox` as a developer uses it: devices that share nothing except
 * the relay of their own sandbox, and that find their data again after a crash
 * and after the whole sandbox went down.
 */
import { afterAll, beforeAll, expect } from "bun:test";
import { test } from "@ahpx/understudy";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { REPO_ROOT } from "./readaware";

const root = realpathSync.native(mkdtempSync(join(tmpdir(), "readaware-sandboxes-")));

async function sandbox(...args: string[]): Promise<string> {
  const child = Bun.spawn([process.execPath, join(REPO_ROOT, "apps/desktop/sandbox/cli.ts"), ...args], {
    env: { ...process.env, READAWARE_SANDBOX_ROOT: root },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`sandbox ${args.join(" ")} failed (${code}):\n${stdout}${stderr}`);
  return stdout;
}

/** The titles on a device's shelf. */
async function shelf(device: string): Promise<string[]> {
  const { books } = JSON.parse(await sandbox("ra", device, "--json", "books", "list")) as {
    books: Array<{ title: string }>;
  };
  return books.map(({ title }) => title).sort();
}

async function eventually(check: () => Promise<boolean>, what: string): Promise<void> {
  const deadline = Date.now() + 60_000;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`Not within a minute: ${what}`);
    await Bun.sleep(250);
  }
}

beforeAll(async () => {
  // The runner has built the app.
  await sandbox("up", "laptop", "phone", "--no-build");
}, 180_000);
afterAll(async () => {
  await sandbox("rm");
  rmSync(root, { recursive: true, force: true });
}, 60_000);

test("devices keep to themselves until they are connected to the account", async () => {
  await sandbox("import", "laptop", "--books", "3", "--kilobytes", "2");
  expect(await shelf("laptop")).toHaveLength(3);
  expect(await shelf("phone")).toEqual([]);
  await sandbox("connect", "laptop", "phone");
  await eventually(async () => (await shelf("phone")).length === 3, "the phone has the laptop's books");
}, 180_000);

test("a device without a network misses what the others do, until it is back", async () => {
  await sandbox("net", "phone", "offline");
  await sandbox("import", "laptop", "--books", "1", "--kilobytes", "2", "--seed", "2");
  await sandbox("sync", "laptop");
  expect(await shelf("phone")).toHaveLength(3);
  await sandbox("net", "phone", "online");
  await eventually(async () => {
    await sandbox("sync", "phone");
    return (await shelf("phone")).length === 4;
  }, "the phone catches up");
}, 180_000);

test("a crash, and the whole sandbox going down, keep every device's data and its account", async () => {
  await sandbox("crash", "laptop");
  expect(await sandbox("status")).toMatch(/^laptop {2}closed$/m);
  await sandbox("start", "laptop");
  expect(await shelf("laptop")).toHaveLength(4);
  await sandbox("down");
  expect(await sandbox("list")).toBe("default  down\n");
  await sandbox("up", "--no-build");
  expect(await shelf("phone")).toHaveLength(4);
  // Still signed in, to the relay on the address it had.
  await sandbox("sync", "laptop", "phone");
}, 180_000);
