import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { act } from "react";
import { wait } from "@read-aware/ui/testing";
import { libraryBookRow } from "@tests/fixtures/native-rows";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { eventually } from "@tests/helpers/eventually";
import * as dialog from "@/platform/native-dialog";
import * as environment from "@/platform/environment";
import { useBookImport } from "./useBookImport";

let app: AppDom;
const restore: (() => void)[] = [];
beforeEach(async () => {
  app = await installAppDom();
});
afterEach(async () => {
  while (restore.length > 0) restore.pop()?.();
  await app.cleanup();
});

function spy<T extends { mockRestore(): void }>(value: T): T {
  restore.push(() => value.mockRestore());
  return value;
}

const settle = (ms: number) => act(() => wait(ms));

/**
 * The import guard allows one native picker at a time. On Android the system
 * picker is a separate activity; when its answer (a cancel especially) went
 * missing, the guard stayed locked and every later Import tap did nothing
 * until the app was killed. The pick must settle on cancel and unlock.
 */
test("on Android, cancelling the picker unlocks Import so the next tap opens the picker again", async () => {
  spy(spyOn(environment, "isAndroid").mockReturnValue(true));
  spy(spyOn(environment, "isMacOS").mockReturnValue(false));
  let opened = 0;
  // The dialog plugin's Android response is the channel that got lost: it never answers here.
  spy(
    spyOn(dialog, "open").mockImplementation(() => {
      opened += 1;
      return new Promise<never>(() => {});
    }),
  );
  let generation = -1;
  let parked: string | null = null;
  app.native
    .answer("book_pick_start", (args: { generation: number }) => {
      opened += 1;
      generation = args.generation;
      parked = null;
      return null;
    })
    .answer("book_pick_poll", () => {
      const result = parked;
      parked = null;
      return result;
    });

  let importer!: ReturnType<typeof useBookImport>;
  const errors: unknown[] = [];
  function Harness() {
    importer = useBookImport({ reportError: (error) => errors.push(error) });
    return null;
  }
  await app.render(<Harness />);

  await act(async () => importer.openImportPicker());
  await settle(0);
  expect(opened).toBe(1);

  // A second tap while the picker is up does not open another one.
  await act(async () => importer.openImportPicker());
  await settle(400);
  expect(opened).toBe(1);

  // The user backs out of the system picker: MainActivity parks an empty result.
  parked = `${generation}\n`;
  await settle(700);

  await act(async () => importer.openImportPicker());
  await settle(0);
  expect(opened).toBe(2);
  expect(errors).toEqual([]);

  // Leave no pick polling behind this test.
  parked = `${generation}\n`;
  await settle(700);
});

/** The header's folder import, as the More menu calls it. */
function FolderImport({ errors }: { errors: unknown[] }) {
  const { openFolderImportPicker } = useBookImport({ reportError: (error) => errors.push(error) });
  return (
    <button type="button" onClick={openFolderImportPicker}>
      Import folder
    </button>
  );
}
const pickFolder = () => app.user.click(app.screen.getByRole("button", { name: "Import folder" }));

test("a picked folder without books says so, and gives the folder back", async () => {
  app.native
    .answer("book_folder_pick", {
      rootName: "Taxes",
      files: [{ path: "/Taxes/2026.xlsx", relativePath: "2026.xlsx", size: 9 }],
      truncated: false,
    })
    .answer("book_folder_release", null);
  const errors: unknown[] = [];
  await app.render(<FolderImport errors={errors} />);
  await pickFolder();
  expect((await app.screen.findByRole("status")).textContent).toContain("“Taxes” has no books to import.");
  await eventually(() => expect(app.native.callsTo("book_folder_release")).toHaveLength(1));
  expect(app.native.callsTo("library_import")).toEqual([]);
  expect(errors).toEqual([]);
});

test("a folder's books keep their place in it and are counted, the folder held until the last is read", async () => {
  const file = (relativePath: string) => ({ path: `/Classics/${relativePath}`, relativePath, size: 4 });
  app.native
    .answer("book_folder_pick", {
      rootName: "Classics",
      files: [file("Austen/Persuasion.epub"), file("Austen/Emma.epub"), file("cover.jpg"), file("Walden.epub")],
      truncated: false,
    })
    .answer("read_book_head", new TextEncoder().encode("A book.").buffer)
    .answer("library_import", ({ request }: { request: { bookId: string; fileName: string } }) => {
      expect(app.native.callsTo("book_folder_release")).toEqual([]);
      const book = libraryBookRow(request.bookId, { title: request.fileName, author: "" });
      return request.fileName === "Emma.epub"
        ? { status: "duplicate", book }
        : { status: "imported", book, cover: "none", metadataDeferred: false, events: [] };
    })
    .answer("library_get_book", ({ id }: { id: string }) => libraryBookRow(id, { title: id, author: "" }))
    .answer("book_folder_release", null);
  const errors: unknown[] = [];
  await app.render(<FolderImport errors={errors} />);
  await pickFolder();
  const notice = (await app.screen.findByRole("status")).textContent;
  expect(notice).toContain("Imported “Classics”");
  expect(notice).toContain("2 new books. 1 was already in your library.");
  const imports = app.native.callsTo("library_import") as { request: { sourcePath: string } }[];
  expect(imports.map(({ request }) => request.sourcePath).sort()).toEqual([
    "Classics/Austen/Emma.epub",
    "Classics/Austen/Persuasion.epub",
    "Classics/Walden.epub",
  ]);
  await eventually(() => expect(app.native.callsTo("book_folder_release")).toHaveLength(1));
  expect(errors).toEqual([]);
});

test("a folder pick backed out of does nothing, and one with too many books is refused and given back", async () => {
  app.native.answer("book_folder_pick", null).answer("book_folder_release", null);
  const errors: unknown[] = [];
  await app.render(<FolderImport errors={errors} />);
  await pickFolder();
  await eventually(() => expect(app.native.callsTo("book_folder_pick")).toHaveLength(1));
  await settle(0);
  expect(app.screen.queryAllByRole("status")).toHaveLength(0);
  expect(app.native.callsTo("book_folder_release")).toEqual([]);

  app.native.answer("book_folder_pick", { rootName: "Everything", files: [], truncated: true });
  await pickFolder();
  await eventually(() => expect(errors).toMatchObject([{ code: "library/folder-too-large" }]));
  expect(app.native.callsTo("book_folder_release")).toHaveLength(1);
});
