import { expect, test } from "bun:test";
import {
  buildSearchPath,
  decodeEntities,
  filesizeBytes,
  filterBooks,
  hasNextPage,
  isbnOf,
  languageTag,
  loginErrorCode,
  mimeTypeForExtension,
  parseContentDisposition,
  parseLoginError,
  parseProfile,
  parseSearchPage,
  parseSetCookieHeader,
  sanitizeFilename,
  stripTags,
  type ZlibBook,
} from "../src/zlibrary";

const SEARCH_HTML = `<!doctype html><html><body>
<div class="book-item resItemBoxBooks">
  <div class="counter">1</div>
  <z-bookcard id="26610712" isbn="9787229042066" href="/book/Ej8q7Dmrv9/%E4%B8%89%E4%BD%93.html"
    download="/dl/ABVGVr08wz" deleted="0" publisher="重庆出版社" language="Chinese" year="2008"
    extension="epub" filesize="2.48 MB" rating="5.0" quality="5">
    <img data-src="https://s3proxy-alp2-covers.cdn-zlib.sk/covers100/three.jpg">
    <div slot="title">三体 &amp; 地球往事</div>
    <div slot="author">刘慈欣</div>
    <div slot="note"></div>
  </z-bookcard>
</div>
<div class="book-item"><z-bookcard id="2" download="/dl/SECOND" href="/book/two" title="Ignored" deleted="0">
  <img src="https://example.com/two.jpg"><div slot="title">Second Book</div><div slot="author">A. Writer</div>
</z-bookcard></div>
<div class="book-item"><z-bookcard id="3" deleted="1" download="/dl/DELETED" href="/book/three"></z-bookcard></div>
<z-bookcard id="4" deleted="0" href="/book/no-token"></z-bookcard>
<div class="paginator"><noscript><a href="/s/?q=%E4%B8%89%E4%BD%93&amp;page=2">next page</a></noscript></div>
</body></html>`;

test("a search page yields its book cards and whether another page follows", () => {
  const page = parseSearchPage(SEARCH_HTML, 1);
  expect(page.books).toHaveLength(2);
  expect(page.hasNext).toBe(true);
  expect(page.books[0]).toMatchObject({
    id: "26610712",
    isbn: "9787229042066",
    href: "/book/Ej8q7Dmrv9/%E4%B8%89%E4%BD%93.html",
    download: "/dl/ABVGVr08wz",
    publisher: "重庆出版社",
    language: "Chinese",
    year: "2008",
    extension: "epub",
    filesize: "2.48 MB",
    rating: "5.0",
    title: "三体 & 地球往事",
    author: "刘慈欣",
    coverUrl: "https://s3proxy-alp2-covers.cdn-zlib.sk/covers100/three.jpg",
  });
  expect(page.books[1]).toMatchObject({
    id: "2",
    download: "/dl/SECOND",
    title: "Second Book",
    author: "A. Writer",
    coverUrl: "https://example.com/two.jpg",
  });
  expect(hasNextPage(SEARCH_HTML, 1)).toBe(true);
  expect(hasNextPage(SEARCH_HTML, 2)).toBe(false);
  expect(hasNextPage("<html>no pagination</html>", 1)).toBe(false);
});

test("search paths carry the site’s query parameters", () => {
  const path = buildSearchPath(
    {
      query: " 三体 ",
      language: "chinese",
      extension: "epub",
      yearFrom: "2000",
      yearTo: "2010",
      order: "titleA",
    },
    2,
  );
  const url = new URL(path, "https://z-library.sk");
  expect(url.pathname).toBe("/s/");
  expect(url.searchParams.get("q")).toBe("三体");
  expect(url.searchParams.get("page")).toBe("2");
  expect(url.searchParams.get("order")).toBe("titleA");
  expect(url.searchParams.get("languages[]")).toBe("chinese");
  expect(url.searchParams.get("extensions[]")).toBe("EPUB");
  expect(url.searchParams.get("yearFrom")).toBe("2000");
  expect(url.searchParams.get("yearTo")).toBe("2010");
  expect(buildSearchPath({ query: "Dune" }, 1)).toBe("/s/?q=Dune");
});

test("the chosen filters are applied again to returned cards", () => {
  const book = (overrides: Partial<ZlibBook>): ZlibBook => ({
    id: "1",
    isbn: "",
    href: "",
    download: "/dl/X",
    publisher: "",
    language: "",
    year: "",
    extension: "",
    filesize: "",
    rating: "",
    quality: "",
    title: "Book",
    author: "",
    note: "",
    coverUrl: null,
    ...overrides,
  });
  const books = [
    book({ id: "a", extension: "epub", language: "Chinese", year: "2008" }),
    book({ id: "b", extension: "pdf", language: "Chinese", year: "2008" }),
    book({ id: "c", extension: "epub", language: "English", year: "2015" }),
    book({ id: "d", extension: "", language: "", year: "" }),
  ];
  expect(filterBooks(books, { query: "x", extension: "epub" }).map((entry) => entry.id)).toEqual(["a", "c", "d"]);
  expect(filterBooks(books, { query: "x", language: "chinese" }).map((entry) => entry.id)).toEqual(["a", "b", "d"]);
  expect(filterBooks(books, { query: "x", yearFrom: "2010", yearTo: "2020" }).map((entry) => entry.id)).toEqual([
    "c",
    "d",
  ]);
});

test("a logged-in profile reports its name and daily limit", () => {
  const profile = `<section class="navigation-element navigation-user-card-element logged">
    <div class="user-card"><div class="user-card__name"><a href="/profile">AHpx</a></div></div>
  </section>
  <div class="caret-scroll__title"> 1/10 </div>
  <div class="caret-scroll__desc"><i class="zlibicon-download"></i><span>Daily limit</span></div>`;
  expect(parseProfile(profile)).toEqual({ loggedIn: true, name: "AHpx", dailyLimit: "1/10" });
  expect(parseProfile(`<div class="user-card__name"><a href="/profile">Reader</a></div>`)).toEqual({
    loggedIn: false,
    name: null,
    dailyLimit: null,
  });
  expect(parseProfile(`<a href='/logout' class='logout'></a><div class="user-card__name"><a>Bob</a></div>`)).toEqual({
    loggedIn: true,
    name: "Bob",
    dailyLimit: null,
  });
});

test("combined Set-Cookie headers are split without cutting an Expires date", () => {
  const header =
    "__diamwall=0x3516557621; Path=/; Expires=Thu, 31 Dec 2026 14:39:44 GMT; Domain=.z-library.sk; Secure; SameSite=None, " +
    "bsrv=60087d02; path=/, remix_userkey=abc123; Path=/; HttpOnly, c_time=null; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Path=/";
  expect(parseSetCookieHeader(header)).toEqual([
    { name: "__diamwall", value: "0x3516557621", expired: false },
    { name: "bsrv", value: "60087d02", expired: false },
    { name: "remix_userkey", value: "abc123", expired: false },
    { name: "c_time", value: "null", expired: true },
  ]);
  expect(parseSetCookieHeader("__Host-dw_session_v2=v2.abc; Max-Age=3600; Path=/; Secure; HttpOnly")).toEqual([
    { name: "__Host-dw_session_v2", value: "v2.abc", expired: false },
  ]);
  expect(parseSetCookieHeader("a=1; Max-Age=0")).toEqual([{ name: "a", value: "1", expired: true }]);
});

test("a download name follows the server’s Content-Disposition", () => {
  expect(
    parseContentDisposition(
      `attachment; filename="三体 (刘慈欣) (z-library.sk).epub";filename*=UTF-8''%E4%B8%89%E4%BD%93%20%28%E5%88%98%E6%85%88%E6%AC%A3%29.epub`,
    ),
  ).toBe("三体 (刘慈欣).epub");
  expect(parseContentDisposition('attachment; filename="a/b:c.epub"')).toBe("a_b_c.epub");
  expect(parseContentDisposition(null)).toBeNull();
  expect(sanitizeFilename(" ..  ")).toBe("book");
  expect(sanitizeFilename('Dune: "Deluxe"?.epub')).toBe("Dune_ _Deluxe__.epub");
});

test("login errors and small helpers are read from the page", () => {
  const failed = `<form><div class="form-error validation-error">Incorrect email or password</div></form>`;
  expect(parseLoginError(failed)).toBe("Incorrect email or password");
  expect(loginErrorCode(parseLoginError(failed))).toBe("invalid-credentials");
  expect(loginErrorCode("Too many attempts")).toBe("login-failed");
  expect(parseLoginError("<p>no error</p>")).toBeNull();
  expect(decodeEntities("A &amp; B &#x4e09; &#20307; &quot;x&quot; &#39;y&#39;")).toBe("A & B 三 体 \"x\" 'y'");
  expect(stripTags("<div><span>三体</span> &amp; <b>地球</b></div>")).toBe("三体 & 地球");
  expect(languageTag("Chinese")).toBe("zh");
  expect(languageTag("Klingon")).toBeNull();
  expect(isbnOf("978-7-229-04206-6")).toBe("9787229042066");
  expect(isbnOf("0-306-40615-2")).toBe("0306406152");
  expect(isbnOf("not-an-isbn")).toBeNull();
  expect(filesizeBytes("2.48 MB")).toBe(2600468);
  expect(filesizeBytes("1 KB")).toBe(1024);
  expect(filesizeBytes("unknown")).toBeNull();
  expect(mimeTypeForExtension("EPUB")).toBe("application/epub+zip");
  expect(mimeTypeForExtension("mystery")).toBe("application/octet-stream");
});
