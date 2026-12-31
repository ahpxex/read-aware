/**
 * Z-Library signs in with an account, searches the catalogue, streams a chosen
 * book into the library and adds what the catalogue knows about it. All
 * requests meet a local fake server through FakeWeb.routeOrigins.
 */
import { afterAll, beforeAll, describe, expect as assert } from "bun:test";
import { readFileSync } from "node:fs";
import { expect, type LaunchedApp, test } from "@ahpx/understudy";
import { FakeWeb } from "./fake-web";
import { png } from "./images";
import { launchReadAware } from "./readaware";
import { BOOKS, closeSettings, coverOf, openPluginPage } from "./ui";

const BOOK_TITLE = BOOKS.refactoring.title;

const SEARCH_HTML = `<html><body>
<z-bookcard id="26610712" isbn="9780134757599" href="/book/Ej8q7Dmrv9/refactoring.html"
  download="/dl/TESTTOKEN" deleted="0" publisher="Addison-Wesley" language="English" year="2018"
  extension="epub" filesize="6.28 MB" rating="4.5" quality="5">
  <img data-src="https://s3proxy-alp2-covers.cdn-zlib.sk/covers100/refactoring.jpg">
  <div slot="title">${BOOK_TITLE}</div>
  <div slot="author">Martin Fowler</div>
</z-bookcard>
</body></html>`;

const PROFILE_HTML = `<section class="navigation-element navigation-user-card-element logged">
  <div class="user-card"><div class="user-card__name"><a href="/profile">Reader</a></div></div>
</section>
<div class="caret-scroll__title"> 1/10 </div>
<div class="caret-scroll__desc"><span>Daily limit</span></div>`;

describe("the Z-Library plugin", () => {
  let app: LaunchedApp;
  const web = FakeWeb.start();
  const epub = new Uint8Array(readFileSync(BOOKS.refactoring.file));

  web.route("GET /", () => new Response("<html>home</html>", { status: 200 }));
  web.route("POST /login", () => {
    const headers = new Headers({ location: "/" });
    headers.append("set-cookie", "remix_userkey=test-key; Path=/; HttpOnly");
    headers.append("set-cookie", "remix_userid=23209674; Path=/");
    return new Response(null, { status: 302, headers });
  });
  web.route("GET /profile", (request) =>
    request.headers.get("cookie")?.includes("remix_userkey=test-key")
      ? new Response(PROFILE_HTML, { status: 200 })
      : new Response(null, { status: 302, headers: { location: "/login" } }),
  );
  web.route("GET /s/", () => new Response(SEARCH_HTML, { status: 200 }));
  web.route(
    "GET /dl/TESTTOKEN",
    () =>
      new Response(null, { status: 302, headers: { location: "https://cdl.ncdn.ec/books-files/refactoring.epub" } }),
  );
  web.route(
    "GET /covers100/refactoring.jpg",
    () => new Response(png(200, 300, [180, 90, 40]), { headers: { "content-type": "image/png" } }),
  );
  web.route("GET /books-files/refactoring.epub", () => {
    const headers = new Headers({
      "content-type": "application/epub+zip",
      "content-disposition": 'attachment; filename="refactoring.epub"',
      "content-length": String(epub.byteLength),
    });
    return new Response(epub, { status: 200, headers });
  });

  beforeAll(async () => {
    app = await launchReadAware({ library: [] });
    await web.routeOrigins(app, [
      "https://z-library.sk",
      "https://cdl.ncdn.ec",
      "https://s3proxy-alp2-covers.cdn-zlib.sk",
    ]);
  });
  afterAll(async () => {
    await app?.close();
    await web.stop();
  });

  test("signs in, searches and downloads a book into the library", async () => {
    const page = await openPluginPage(app, "Z-Library");
    await expect(page.getByText("Not signed in", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Sign in", exact: true }).click();

    const form = page.getByRole("form");
    await form.getByRole("textbox", { name: "Email" }).fill("reader@example.com");
    await form.getByRole("textbox", { name: "Password" }).fill("hunter2");
    await form.getByRole("button", { name: "Sign in", exact: true }).click();

    await expect(page.getByText("Reader (reader@example.com)", { exact: true })).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText("1/10", { exact: true })).toBeVisible();
    const login = web.requested("/login")[0];
    assert(login?.body.includes("email=reader%40example.com"));
    assert(login?.body.includes("password=hunter2"));

    await page.getByRole("button", { name: "Search Z-Library", exact: true }).click();
    const search = page.getByRole("form");
    await search.getByRole("textbox", { name: "Title, author, ISBN, or keyword" }).fill("Refactoring");
    await search.getByRole("button", { name: "Search", exact: true }).click();
    await expect(page.getByText("Results for Refactoring", { exact: true })).toBeVisible({ timeout: 15_000 });
    assert(web.requested("/s/")[0]?.headers.get("cookie")?.includes("remix_userkey=test-key"));
    await page.getByText(BOOK_TITLE, { exact: true }).click();
    await page.getByRole("button", { name: "Download", exact: true }).click();

    await expect(page.getByText("Added to your library", { exact: true })).toBeVisible({ timeout: 30_000 });
    assert(web.requested("/dl/TESTTOKEN")[0]?.headers.get("cookie")?.includes("remix_userkey=test-key"));
    await closeSettings(app);

    // The downloaded file is on the shelf under the title its pages carry.
    await expect(coverOf(app, BOOK_TITLE)).toHaveCount(1);
  });
});
