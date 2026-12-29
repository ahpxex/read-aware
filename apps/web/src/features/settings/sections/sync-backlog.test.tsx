/**
 * The outbox backlogs as Data & Sync (and a transport's page) shows them: the
 * sync feature's backlog hooks over the native store's counts, told by
 * `SyncOverview`, with only the native side answered (`sync_outbox_counts`,
 * `sync_book_backlog`). A count the store cannot read is said, never shown as
 * "nothing waiting".
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { useSyncBacklog, useSyncBookBacklog, type SyncBookBacklogRow } from "@/features/sync";
import { idle } from "@/features/sync/components/sync.fixtures";
import { SyncOverview } from "./SyncOverview";

let app: AppDom;
beforeEach(async () => {
  app = await installAppDom();
});
afterEach(() => app.cleanup());

function Backlogs({ active }: { active: boolean }) {
  const backlog = useSyncBacklog(active);
  const books = useSyncBookBacklog(active);
  return (
    <SyncOverview
      status={idle}
      backlog={backlog.value}
      backlogError={backlog.error}
      bookBacklog={books.value}
      bookBacklogError={books.error}
      movingBookTitle={null}
      onSyncNow={() => undefined}
    />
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
const KINDRED: SyncBookBacklogRow = { ...DUNE, bookId: "book-kindred", title: "Kindred", byteSize: 2048 };

test("counts the store cannot read are said, not shown as nothing waiting", async () => {
  app.native.fail("sync_outbox_counts", "db/locked", "database is locked");
  app.native.fail("sync_book_backlog", "db/locked", "database is locked");

  await app.render(<Backlogs active />);

  await app.screen.findByText(/Couldn’t count what’s waiting to sync/);
  const alert = await app.screen.findByRole("alert");
  expect(alert.textContent).toContain("ReadAware is busy with your library. Try again in a moment.");
  expect(alert.textContent).not.toContain("database is locked");
});

test("changes that wait are counted, and a read that fails after one that worked drops the count", async () => {
  app.native.answer("sync_outbox_counts", { events: 3, blobs: 1, unverifiedEvents: 0, unverifiedBlobs: 0 });
  app.native.answer("sync_book_backlog", []);
  await app.render(<Backlogs active />);
  await app.screen.findByText("Waiting to send: 3 changes, 1 file");

  app.native.fail("sync_outbox_counts", "db/locked", "database is locked");
  app.native.fail("sync_book_backlog", "db/locked", "database is locked");
  // The panel looked away and back: both are read again.
  await app.render(<Backlogs active={false} />);
  await app.render(<Backlogs active />);

  await app.screen.findByRole("heading", { name: "Couldn’t count what’s waiting to sync" });
  await app.screen.findByRole("alert");
  expect(app.screen.queryByText(/Waiting to send/)).toBeNull();
});

test("a book that is sent while the reader looks stays among the covers, as uploaded", async () => {
  app.native.answer("sync_outbox_counts", { events: 0, blobs: 2, unverifiedEvents: 0, unverifiedBlobs: 0 });
  app.native.answer("sync_book_backlog", [DUNE, KINDRED]);
  await app.render(<Backlogs active />);
  await app.screen.findByRole("heading", { name: "Uploading, 2 books to go" });
  const covers = app.within(app.screen.getByRole("list", { name: "Books being uploaded" }));
  expect(covers.getAllByRole("button").map((cover) => cover.getAttribute("aria-label"))).toEqual([
    "Dune, 1 kB · Waiting to upload",
    "Kindred, 2 kB · Waiting to upload",
  ]);

  app.native.answer("sync_outbox_counts", { events: 0, blobs: 1, unverifiedEvents: 0, unverifiedBlobs: 0 });
  app.native.answer("sync_book_backlog", [KINDRED]);
  await app.render(<Backlogs active={false} />);
  await app.render(<Backlogs active />);

  await app.screen.findByRole("heading", { name: "Uploading, 1 book to go" });
  await app.screen.findByRole("button", { name: "Dune, 1 kB · Uploaded" });
  // Pointing at a cover names it for the eye.
  await app.user.hover(app.screen.getByRole("button", { name: /^Kindred/ }));
  await app.screen.findByText("· 2 kB · Waiting to upload", { exact: false });
});
