import { expect, test } from "bun:test";

// Runs in its own process: it installs a fake Tauri bridge on `window`, which
// other suites in the shared test process must not see.
if (process.env.PLUGIN_SECRET_READS_CASE === "1") {
  const stored = new Map<string, string>();
  const writes: { resolve(): void; reject(error: unknown): void }[] = [];
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      __TAURI_INTERNALS__: {
        invoke: (command: string, args: { key: string; value?: string }) => {
          if (command === "secret_get") return Promise.resolve(stored.get(args.key) ?? null);
          if (command === "secret_set" || command === "secret_delete") {
            // The write lands when the test lets it.
            return new Promise<void>((resolve, reject) =>
              writes.push({
                resolve: () => {
                  if (command === "secret_set") stored.set(args.key, args.value!);
                  else stored.delete(args.key);
                  resolve();
                },
                reject,
              }),
            );
          }
          return Promise.resolve();
        },
      },
    },
  });
  const { deletePluginSecret, getPluginSecret, setPluginSecret } = await import("./secret-store");
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

  test("a read waits for the writes of its key already on their way", async () => {
    const saved = setPluginSecret("webdav-sync", "password", "app-password", "user");
    const read = getPluginSecret("webdav-sync", "password");
    let value: string | null | undefined;
    void read.then((result) => {
      value = result;
    });
    await tick();
    expect(value).toBeUndefined();
    writes.shift()!.resolve();
    await saved;
    expect(await read).toBe("app-password");

    // A failed write ends the wait as well; the read returns what is stored.
    const failed = setPluginSecret("webdav-sync", "password", "next-password", "user");
    const afterFailure = getPluginSecret("webdav-sync", "password");
    await tick();
    writes.shift()!.reject({ code: "db/locked" });
    await expect(failed).rejects.toThrow("db/locked");
    expect(await afterFailure).toBe("app-password");

    // Two writes in a row: the read waits for both.
    const first = deletePluginSecret("webdav-sync", "password", "user");
    const second = setPluginSecret("webdav-sync", "password", "third-password", "user");
    const afterBoth = getPluginSecret("webdav-sync", "password");
    await tick();
    writes.shift()!.resolve();
    await first;
    await tick();
    writes.shift()!.resolve();
    await second;
    expect(await afterBoth).toBe("third-password");
  });

  test("a read of another key does not wait", async () => {
    const pending = setPluginSecret("webdav-sync", "password", "fourth-password", "user");
    expect(await getPluginSecret("webdav-sync", "token")).toBeNull();
    await tick();
    writes.shift()!.resolve();
    await pending;
  });
} else {
  test("isolated plugin secret reads after writes", async () => {
    const child = Bun.spawn([process.execPath, "test", import.meta.path], {
      env: { ...process.env, PLUGIN_SECRET_READS_CASE: "1" },
      stdout: "ignore",
      stderr: "pipe",
    });
    const output = await new Response(child.stderr).text();
    expect(await child.exited, output).toBe(0);
    expect(output).toContain("2 pass");
  }, 30_000);
}
