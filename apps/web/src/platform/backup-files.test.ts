import { afterAll, expect, spyOn, test } from "bun:test";
import { installNativeShell } from "@tests/helpers/native-shell";

if (process.env.BACKUP_FILES_PROOF === "1") {
  type Pending = { command: string; args: any; resolve(value?: unknown): void; reject(error: unknown): void };
  const pending: Pending[] = [],
    holds = new Set<string>();
  const receipt = { sha256: "a".repeat(64), byteSize: 7 };
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: () => null } });
  const native = installNativeShell();
  afterAll(() => native.restore());
  // A held command waits for the test to settle it; otherwise it answers at once.
  const serve = (command: string, answer: (args: any) => unknown = () => null) =>
    native.answer(command, (args: any) =>
      holds.has(command)
        ? new Promise((resolve, reject) => pending.push({ command, args, resolve, reject }))
        : answer(args),
    );
  const CHUNKS = ["blob_write_chunk", "blob_write_chunk_raw"];
  for (const command of ["put_blob", "blob_write_commit", "blob_download_commit"]) serve(command, () => receipt);
  for (const command of [
    "blob_write_open",
    ...CHUNKS,
    "blob_write_abort",
    "blob_download_append",
    "blob_download_append_raw",
    "blob_download_seal_part",
    "delete_blob",
  ])
    serve(command);
  serve("blob_download_open", () => ({ token: "download-token", nextPart: 0 }));
  serve("local_device_get", () => ({ deviceId: "files-proof", lastHlcWallMs: null, lastHlcCounter: null }));
  serve("commit_events", (args) => ({ appended: args.events.length, applied: args.events.length }));
  for (const command of ["ai_chat_load", "reading_sessions_pending", "restored_credentials_pending"])
    serve(command, () => []);
  serve("ai_chat_commit");
  serve("backup_close_reading_sessions", () => []);
  const blobs = await import("./blob-store"),
    environment = await import("./environment");
  const { withDomainBackup } = await import("./domain-write-gate");
  const { saveConversation, clearConversation } = await import("../features/ai/lib/conversation-store");
  const { durableWrites } = await import("./write-settlement");
  const basis = { account: null, deletions: null };
  const tick = () => Bun.sleep(0);
  const take = (command: string) => {
    const index = pending.findIndex((call) => call.command === command);
    expect(index).toBeGreaterThanOrEqual(0);
    return pending.splice(index, 1)[0]!;
  };

  test.each(["raw", "large", "mobile"])(
    "%s blob writes retain admission through their final physical commit",
    async (mode) => {
      const mobile = spyOn(environment, "isMobileOS").mockReturnValue(mode === "mobile");
      const command = mode === "raw" ? "put_blob" : "blob_write_commit";
      const bytes = new Uint8Array(mode === "large" ? 9 * 1024 * 1024 : mode === "mobile" ? 300 * 1024 : 7).fill(13);
      holds.add(command);
      let captured = false;
      const write = blobs.putDesktopBlob(`booktext:${mode}`, bytes, "application/json");
      const backup = withDomainBackup(async () => {
        captured = true;
      });
      await tick();
      expect(captured).toBe(false);
      take(command).resolve(receipt);
      expect(await write).toEqual(receipt);
      await backup;
      expect(captured).toBe(true);
      holds.clear();
      mobile.mockRestore();
    },
  );

  test.each([false, true])(
    "failed staged upload waits for abort cleanup, preserving its original failure (mobile=%s)",
    async (mobileMode) => {
      const mobile = spyOn(environment, "isMobileOS").mockReturnValue(mobileMode);
      holds.add("blob_write_abort");
      for (const command of CHUNKS) native.fail(command, "db/locked", "synthetic chunk failure");
      let ended = false,
        captured = false;
      const write = blobs.putDesktopBlob("bookfile:failed", new Uint8Array(9 * 1024 * 1024)).catch((error) => {
        ended = true;
        return error;
      });
      const backup = withDomainBackup(async () => {
        captured = true;
      });
      await tick();
      expect(ended).toBe(false);
      expect(captured).toBe(false);
      take("blob_write_abort").resolve();
      expect(await write).toMatchObject({ code: "db/locked" });
      await backup;
      expect(captured).toBe(true);
      for (const command of CHUNKS) serve(command);
      holds.clear();
      mobile.mockRestore();
    },
  );

  test.each([false, true])(
    "a resumable download commits through the same physical boundary (mobile=%s)",
    async (mobileMode) => {
      const mobile = spyOn(environment, "isMobileOS").mockReturnValue(mobileMode);
      const download = await blobs.openDesktopBlobDownload("bookfile:incremental", 1, null, basis);
      await download.appendPart(0, new Uint8Array([1, 2, 3]));
      expect(native.calls.at(-2)?.command).toBe(mobileMode ? "blob_download_append" : "blob_download_append_raw");
      expect(native.calls.at(-1)).toMatchObject({
        command: "blob_download_seal_part",
        args: { key: "bookfile:incremental", token: "download-token", index: 0 },
      });
      holds.add("blob_download_commit");
      const work = download.commit("application/epub+zip");
      let captured = false;
      const backup = withDomainBackup(async () => {
        captured = true;
      });
      await tick();
      expect(captured).toBe(false);
      take("blob_download_commit").resolve(receipt);
      expect(await work).toEqual(receipt);
      await backup;
      holds.clear();
      mobile.mockRestore();
    },
  );

  test("capture rejects fresh blob mutations and a staged download's commit, while its staging may continue", async () => {
    const download = await blobs.openDesktopBlobDownload("bookfile:stream", 2, null, basis);
    await download.appendPart(0, new Uint8Array([1, 2]));
    await withDomainBackup(async () => {
      const before = native.calls.length;
      for (const run of [
        () => blobs.putDesktopBlob("booktext:new", new Uint8Array([1])),
        () => blobs.deleteDesktopBlob("bookfile:old"),
        () => blobs.openDesktopBlobDownload("bookfile:new", 1, null, basis),
        () => download.commit(),
      ]) {
        await expect(run()).rejects.toMatchObject({ code: "backup/busy" });
      }
      expect(native.calls).toHaveLength(before);
      // Staged parts live outside the library, so a capture does not stop them.
      await download.appendPart(1, new Uint8Array([3]));
      expect(native.calls.at(-1)?.command).toBe("blob_download_seal_part");
    });
    await blobs.deleteDesktopBlob("bookfile:old");
    expect(native.calls.at(-1)?.command).toBe("delete_blob");
  });

  test("a chat save captures one candidate and drains its events with their presentation state", async () => {
    const conversationId = "thread-save-proof";
    const messages: import("../features/ai/lib/chat-types").ChatMessage[] = [
      {
        id: "answer",
        role: "assistant",
        content: "accepted",
        createdAt: "2026-09-12T00:00:00Z",
        parts: [{ type: "text", text: "accepted" }],
      },
    ];
    holds.add("ai_chat_load");
    holds.add("ai_chat_commit");
    const write = saveConversation(conversationId, messages);
    messages[0]!.content = "later";
    messages[0]!.parts = [{ type: "text", text: "later" }];
    let captured = false;
    const backup = withDomainBackup(async () => {
      captured = true;
    });
    await tick();
    expect(captured).toBe(false);
    take("ai_chat_load").resolve([]);
    await tick();
    expect(captured).toBe(false);
    const commit = take("ai_chat_commit");
    expect(commit.args.presentation[0]).toEqual({
      id: "answer",
      seq: 0,
      partsJson: '[{"type":"text","text":"accepted"}]',
    });
    const event = commit.args.events.find(
      (event: any) => event.type === "aiMessage.appended" && event.payload.messageId === "answer",
    );
    expect(event.payload.content).toBe("accepted");
    commit.resolve({ appended: 2, applied: 2 });
    await write;
    await backup;
    holds.clear();
    await withDomainBackup(async () => {
      const before = native.calls.length;
      // Existing IDs produce no new events: presentation-only saves still fence.
      await expect(saveConversation(conversationId, messages)).rejects.toMatchObject({ code: "backup/busy" });
      await expect(clearConversation(conversationId)).rejects.toMatchObject({ code: "backup/busy" });
      expect(native.calls).toHaveLength(before);
    });
    holds.add("commit_events");
    const clear = clearConversation(conversationId);
    let closed = false;
    const closing = withDomainBackup(async () => {
      closed = true;
    });
    await tick();
    expect(closed).toBe(false);
    take("commit_events").resolve({ appended: 1, applied: 1 });
    await clear;
    await closing;
    holds.clear();
    expect(durableWrites.size).toBe(0);
  });
} else {
  test("isolated blob and presentation backup admission", async () => {
    const child = Bun.spawn([process.execPath, "test", import.meta.path], {
      env: { ...process.env, BACKUP_FILES_PROOF: "1" },
      stdout: "ignore",
      stderr: "pipe",
    });
    const output = await new Response(child.stderr).text();
    expect(await child.exited, output).toBe(0);
    expect(output).toContain("9 pass");
  });
}
