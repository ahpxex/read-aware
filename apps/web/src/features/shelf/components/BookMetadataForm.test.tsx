/** Editing a book's details: the title is the one field that cannot be left empty. */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { BookMetadataForm, type BookMetadataEdit } from "./BookMetadataForm";

let app: AppDom;
beforeEach(async () => {
  app = await installAppDom();
});
afterEach(() => app.cleanup());

test("a book without a title is not saved: the field says so, and takes the keyboard", async () => {
  const saved: BookMetadataEdit[] = [];
  await app.render(
    <>
      <BookMetadataForm
        formId="metadata"
        title="Walden"
        author="Thoreau"
        authorSort={null}
        record={null}
        onSubmit={(edit) => saved.push(edit)}
      />
      <button type="submit" form="metadata">
        Save
      </button>
    </>,
  );
  const title = app.screen.getByRole("textbox", { name: "Title" });
  await app.user.clear(title);
  await app.user.click(app.screen.getByRole("button", { name: "Save" }));

  expect(saved).toEqual([]);
  expect(title.getAttribute("aria-invalid")).toBe("true");
  expect(app.screen.getByText("A book needs a title.")).toBeDefined();
  expect(app.document.activeElement).toBe(title);

  await app.user.type(title, "Walden; or, Life in the Woods");
  expect(title.getAttribute("aria-invalid")).not.toBe("true");
  await app.user.click(app.screen.getByRole("button", { name: "Save" }));
  expect(saved.map((edit) => edit.title)).toEqual(["Walden; or, Life in the Woods"]);
});
