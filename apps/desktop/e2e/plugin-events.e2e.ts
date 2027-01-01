/** A plugin that acts by itself when something happens: it hears of an import, asks the model and corrects the book. */
import { afterAll, beforeAll, describe, expect as assert } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type LaunchedApp, test } from "@ahpx/understudy";
import { answerBackgroundWork, connectModel, systemStarts } from "./ai";
import { FakeModel, lastUserText } from "./fake-model";
import { launchReadAware } from "./readaware";
import { BOOKS, closeDetails, closeSettings, coverOf, installPluginFolder, openDetails } from "./ui";

const isTidying = systemStarts("You correct the details of a book.");
/** More than one plugin is ever given at once, so that most of them have to wait. */
const MANY = Array.from({ length: 80 }, (_, index) => `Volume ${index + 1} (z-lib.org)`);
const MESSY = ["沙丘 (z-lib.org) 弗兰克·赫伯特【精校版】", "[www.example.com] 呐喊_鲁迅_扫描版"];

describe("a plugin that acts when a book is imported", () => {
  let app: LaunchedApp;
  let folder: string;
  const model = FakeModel.start();
  answerBackgroundWork(model);
  model.respond(isTidying, (request) => {
    const volume = /Volume (\d+)/.exec(lastUserText(request))?.[1];
    if (volume) return { text: JSON.stringify({ title: `Volume ${volume}`, author: "Anonymous" }) };
    return {
      text: JSON.stringify(
        lastUserText(request).includes("沙丘")
          ? { title: "沙丘", author: "弗兰克·赫伯特", publisher: "Chilton Books", published: "1965" }
          : { title: "呐喊", author: "鲁迅", publisher: "新潮社", published: "1923" },
      ),
    };
  });

  beforeAll(async () => {
    folder = await mkdtemp(join(tmpdir(), "readaware-import-"));
    for (const name of [...MESSY, ...MANY])
      await writeFile(join(folder, `${name}.txt`), `${name}\n\nThe first paragraph.\n`);
    app = await launchReadAware({ library: [BOOKS.berger.file] });
    await connectModel(app, model);
    await installPluginFolder(app, join(import.meta.dir, "tidying-plugin"), "Tidying Specimen");
    await closeSettings(app);
  });
  afterAll(async () => {
    await app?.close();
    await model.stop();
    await rm(folder, { recursive: true, force: true });
  });

  const importAll = async (names: string[]) => {
    await app.standIns.queue(
      "dialog.open",
      names.map((name) => join(folder, `${name}.txt`)),
    );
    await app.getByRole("button", { name: "Import", exact: true }).click();
  };

  test("the details of each book are put right, and nothing else about it changes", async () => {
    await importAll(MESSY);

    await expect(coverOf(app, "沙丘")).toBeVisible();
    await expect(coverOf(app, "呐喊")).toBeVisible();
    const details = await openDetails(app, "沙丘");
    await expect(details).toContainText("弗兰克·赫伯特");
    await expect(details).toContainText("Chilton Books");
    await expect(details).toContainText("1965");
    await closeDetails(app);

    // Each book was asked about once: the plugin's own corrections do not set it off again.
    assert(model.requests.filter(isTidying)).toHaveLength(2);
    // The books that were there before are left alone, and no collection is made or filled.
    await expect(coverOf(app, BOOKS.berger.title)).toBeVisible();
    assert(await app.invoke<unknown[]>("library_list_collections")).toEqual([]);
  });

  test("of many books imported at once not one is missed", async () => {
    await importAll(MANY);
    await expect(async () => {
      // The app drops some of a file name's junk itself, so the author tells that the plugin was here.
      const books = await app.invoke<Array<{ title: string; author?: string }>>("library_load");
      assert(books.filter(({ author }) => author === "Anonymous")).toHaveLength(MANY.length);
    }).toPass({ timeout: 60_000 });
    assert(model.requests.filter(isTidying)).toHaveLength(MESSY.length + MANY.length);
  });
});
