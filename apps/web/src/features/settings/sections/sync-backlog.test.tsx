/**
 * The outbox backlogs as Data & Sync (and a transport's page) shows them: the
 * sync feature's backlog hooks over the native store's counts, rendered by the
 * connected rows, with only the native side answered (`sync_outbox_counts`,
 * `sync_book_backlog`). A count the store cannot read is said, never shown as
 * "nothing waiting".
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { useSyncBacklog, useSyncBookBacklog, useSyncStatus, type SyncBookBacklogRow } from "@/features/sync";
import { SyncBookBacklogRows, SyncStatusRow } from "./SyncConnectedRows";

let app: AppDom;
beforeEach(async () => {
  app = await installAppDom();
});
afterEach(() => app.cleanup());

function BacklogRows({ active }: { active: boolean }) {
  const status = useSyncStatus();
  const backlog = useSyncBacklog(active);
  const books = useSyncBookBacklog(active);
  return (
    <>
      <SyncStatusRow
        status={status}
        backlog={backlog.value}
        backlogError={backlog.error}
        movingBookTitle={null}
        onSyncNow={() => undefined}
      />
      <SyncBookBacklogRows bookBacklog={books.value} error={books.error} />
    </>
  );
}

const DUNE: SyncBookBacklogRow = {
  bookId: "book-dune",
  title: "Dune",
  byteSize: 1024,
  pushState: "pending",
  lastError: null,
  localBytes: true,
};

test("counts the store cannot read are said, not shown as nothing waiting", async () => {
  app.native.fail("sync_outbox_counts", "db/locked", "database is locked");
  app.native.fail("sync_book_backlog", "db/locked", "database is locked");

  await app.render(<BacklogRows active />);

  await app.screen.findByText(/Couldn't count what's waiting to sync/);
  const alert = await app.screen.findByRole("alert");
  expect(alert.textContent).toContain("ReadAware is busy with your library. Try again in a moment.");
  expect(alert.textContent).not.toContain("database is locked");
});

test("a read that fails after one that worked drops the old counts", async () => {
  app.native.answer("sync_outbox_counts", { events: 3, blobs: 1, unverifiedEvents: 0, unverifiedBlobs: 0 });
  app.native.answer("sync_book_backlog", [DUNE]);
  await app.render(<BacklogRows active />);
  await app.screen.findByText(/Waiting to send: 3 changes, 1 file/);
  await app.screen.findByText("Dune");

  app.native.fail("sync_outbox_counts", "db/locked", "database is locked");
  app.native.fail("sync_book_backlog", "db/locked", "database is locked");
  // The panel looked away and back: both are read again.
  await app.render(<BacklogRows active={false} />);
  await app.render(<BacklogRows active />);

  await app.screen.findByText(/Couldn't count what's waiting to sync/);
  await app.screen.findByRole("alert");
  expect(app.screen.queryByText(/Waiting to send: 3 changes/)).toBeNull();
  expect(app.screen.queryByText("Dune")).toBeNull();
});
