import { afterEach, beforeEach, expect, test } from "bun:test";
import { httpPluginRequests } from "@tests/helpers/http-plugin";
import { installNativeShell, type NativeShell } from "@tests/helpers/native-shell";
import { appHttpFetch } from "./http-client";

const page = globalThis as { __understudyStandIns?: unknown; __readawareOriginRoutes?: unknown };
let native: NativeShell;
let status: number;

const sent = () => httpPluginRequests(native).map(({ url, maxRedirections }) => ({ url, maxRedirections }));

beforeEach(() => {
  status = 200;
  native = installNativeShell()
    .answer("plugin:http|fetch", 1)
    .answer("plugin:http|fetch_send", () => ({
      status,
      statusText: "",
      url: "https://api.example/search",
      headers: status === 302 ? [["location", "https://elsewhere.example/"]] : [],
      rid: 2,
    }))
    // A lone 1 ends the body.
    .answer("plugin:http|fetch_read_body", [1])
    .answer("plugin:http|fetch_cancel", null)
    .answer("plugin:http|fetch_cancel_body", null);
});

afterEach(() => {
  native.restore();
  delete page.__understudyStandIns;
  delete page.__readawareOriginRoutes;
});

test("a request goes to the address it names, whatever a page says about routes", async () => {
  page.__readawareOriginRoutes = { "https://api.example": "http://127.0.0.1:4100" };
  expect((await appHttpFetch("https://api.example/search")).status).toBe(200);
  expect(sent()).toEqual([{ url: "https://api.example/search", maxRedirections: undefined }]);
});

test("an isolated test instance reaches the local server instead", async () => {
  page.__understudyStandIns = {};
  page.__readawareOriginRoutes = { "https://api.example": "http://127.0.0.1:4100" };
  await appHttpFetch("https://api.example/search?q=dune");
  expect(sent()).toEqual([{ url: "http://127.0.0.1:4100/search?q=dune", maxRedirections: undefined }]);
});

test("credentials never follow a redirect: the native client is told not to, and the answer is refused", async () => {
  status = 302;
  await expect(Promise.resolve(appHttpFetch("https://api.example/search", { redirect: "error" }))).rejects.toThrow(
    "Redirects are not allowed",
  );
  expect((await appHttpFetch("https://api.example/search", { redirect: "manual" })).status).toBe(302);
  expect(sent().map(({ maxRedirections }) => maxRedirections)).toEqual([0, 0]);
});
