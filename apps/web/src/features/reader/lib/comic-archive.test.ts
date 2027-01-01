import { afterEach, expect, spyOn, test } from "bun:test";
import { Archive } from "libarchive.js";
import { installImage } from "@tests/helpers/image-stub";
import { buildComicArchiveBook } from "./comic-archive";

const restore: Array<() => void> = [];
afterEach(() => {
  for (const reset of restore.splice(0)) reset();
});
function fixture(files: Array<{ path: string; file: { name: string } }>) {
  let damaged = false;
  restore.push(installImage(async () => !damaged));
  let closed = 0;
  const extracted: string[] = [];
  const archive = {
    getFilesArray: async () => files,
    extractSingleFile: async (path: string) => {
      extracted.push(path);
      return new File(["image"], path);
    },
    close: async () => {
      closed++;
    },
  };
  const open = spyOn(Archive, "open").mockResolvedValue(archive as unknown as Awaited<ReturnType<typeof Archive.open>>);
  restore.push(() => open.mockRestore());
  return {
    archive,
    extracted,
    get closed() {
      return closed;
    },
    damagePages() {
      damaged = true;
    },
  };
}
const source = () => new File(["synthetic archive"], "fixture.cbr");

test("public archive entries keep root/nested paths, uppercase images and numeric page order", async () => {
  const f = fixture([
    { path: "", file: { name: "cover.PNG" } },
    { path: "pages/", file: { name: "page10.png" } },
    { path: "pages/", file: { name: "page2.PNG" } },
    { path: "", file: { name: "readme.txt" } },
  ]);
  const book = await buildComicArchiveBook(source());
  expect(book.sections.map((section) => section.id)).toEqual(["cover.PNG", "pages/page2.PNG", "pages/page10.png"]);
  await book.getCover!();
  expect(f.extracted).toEqual(["cover.PNG"]);
  await book.destroy!();
  expect(f.closed).toBe(1);
});

test("a page that is no picture or does not unpack is damaged, and releases its URLs", async () => {
  const f = fixture([{ path: "", file: { name: "broken.png" } }]);
  f.damagePages();
  const revoke = spyOn(URL, "revokeObjectURL");
  restore.push(() => revoke.mockRestore());
  const book = await buildComicArchiveBook(source());
  await expect(book.sections[0]!.load!()).rejects.toMatchObject({ code: "book/parse-failed" });
  expect(await book.getCover!()).toBeNull();
  expect(revoke).toHaveBeenCalledTimes(2);
  f.archive.extractSingleFile = async () => {
    throw new Error("Truncated RAR file data");
  };
  await expect(book.sections[0]!.load!()).rejects.toMatchObject({ code: "book/parse-failed" });
  await book.destroy!();
  expect(f.closed).toBe(1);
});

test("failed enumeration and archives without image pages close their decoder", async () => {
  const f = fixture([]);
  await expect(buildComicArchiveBook(source())).rejects.toThrow("No supported image");
  expect(f.closed).toBe(1);
  f.archive.getFilesArray = async () => {
    throw Error("truncated archive");
  };
  await expect(buildComicArchiveBook(source())).rejects.toThrow("truncated archive");
  expect(f.closed).toBe(2);
});
