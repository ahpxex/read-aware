import { expect, test } from "bun:test";
import type {
  PluginBlock,
  PluginCommand,
  PluginContext,
  PluginReaderThemeBase,
  PluginRuntimeTheme,
  PluginView,
} from "@read-aware/plugin-types";
import manifest from "../manifest.json";
import plugin from "./index";
import { STRINGS } from "./strings";
import { createLiveView } from "../../../apps/web/src/features/plugins/runtime/plugin-live-view";

/** The app's translation tags; `en` is each bundle's `default`. */
const LOCALES = ["zh-Hans", "zh-Hant", "ja", "ru", "fr", "de", "es", "ko", "pt-BR", "it", "tr"];

const base = (ref: string): PluginReaderThemeBase => ({
  ref,
  name: ref,
  polarity: ref === "dark" ? "dark" : "light",
  reader: {
    palette: {
      bg: ref === "dark" ? "#111" : "#fff",
      text: "#333",
      selection: "#eee",
      rule: "#aaa",
      faint: "#eee",
      muted: "#777",
    },
    typography: { fontFamily: "plugin:editorial-themes:eb-garamond", fontSize: "large" },
  },
});
function fixture(initial: unknown = null) {
  let document = initial;
  let page: { view(): PluginView | Promise<PluginView> };
  const active = new Map<string, PluginRuntimeTheme>();
  let picked = true,
    failWrite = false,
    failImage = false,
    failRead = false,
    failUpdate = false;
  let openFailure: unknown = null;
  let themeValue = "auto";
  let bases = [base("warm"), base("dark")];
  const deleted: string[] = [],
    released: string[] = [],
    storedAssets: string[] = [],
    logged: { level: string; event: string }[] = [],
    themeUpdates: unknown[][] = [],
    published: { revision: number; view: PluginView }[] = [];
  const observers: { handler: (observation: unknown, delivery?: unknown) => unknown; disposed: boolean }[] = [];
  const assetNames = new Map<string, string>();
  const handles: { disposed: boolean }[] = [];
  const commands: PluginCommand[] = [];
  let sequence = 0;
  const ctx = {
    locale: "en",
    contributions: {
      themes: {
        async readerBases() {
          return bases;
        },
        async register(theme: PluginRuntimeTheme) {
          if (failImage) {
            failImage = false;
            throw new Error("bad image");
          }
          active.set(theme.id, theme);
          const handle = { disposed: false };
          handles.push(handle);
          return {
            dispose() {
              handle.disposed = true;
              if (active.get(theme.id) === theme) active.delete(theme.id);
            },
          };
        },
      },
      settingsPage: {
        register(value: typeof page) {
          page = value;
        },
      },
      commands: {
        register(command: PluginCommand) {
          commands.push(command);
        },
      },
    },
    domains: {
      settings: {
        queries: {
          async read(path: string, target?: unknown) {
            if (failRead) throw { code: "settings/read-failed" };
            return { path, value: themeValue, target: target ?? { kind: "global" } };
          },
          observe(_query: unknown, handler: (observation: unknown, delivery?: unknown) => unknown) {
            const observer = { handler, disposed: false };
            observers.push(observer);
            return {
              dispose() {
                observer.disposed = true;
              },
            };
          },
        },
        commands: {
          async update(changes: { path: string; value: unknown; target?: unknown }[]) {
            if (failUpdate) throw { code: "settings/denied" };
            themeUpdates.push(changes);
            themeValue = String(changes[0]!.value);
            return { changed: changes };
          },
        },
        events: { subscribe() {} },
      },
    },
    services: {
      storage: {
        collection: () => ({
          async get() {
            return document ? { data: structuredClone(document) } : null;
          },
          async put(_id: string, value: unknown) {
            if (failWrite) throw new Error("write failed");
            document = structuredClone(value);
          },
        }),
      },
      resources: {
        async pick() {
          return { resources: picked ? [{ id: "picked", name: "background.png" }] : [] };
        },
        async release(id: string) {
          released.push(id);
        },
        assets: {
          async store(_id: string, options: { key: string; name: string }) {
            storedAssets.push(options.key);
            assetNames.set(options.key, options.name);
            return { asset: { ...options, revision: (++sequence).toString(16).padStart(32, "0") } };
          },
          async open(key: string, _revision: string) {
            if (openFailure) {
              const error = openFailure;
              openFailure = null;
              throw error;
            }
            return { id: `asset:${key}`, name: assetNames.get(key) ?? key };
          },
          async delete(key: string) {
            deleted.push(key);
          },
        },
      },
      ui: {
        async publishView(_channel: unknown, update: { revision: number; view: PluginView }) {
          published.push(update);
          return { status: "applied" };
        },
      },
      logging: {
        async write(entry: { level: string; event: string }) {
          logged.push(entry);
        },
      },
    },
  } as unknown as PluginContext;
  (ctx as Record<"withEvent", unknown>).withEvent = () => ctx;
  ctx.services.ui.liveView = createLiveView(() => ctx.services.ui.publishView);
  return {
    ctx,
    active,
    handles,
    commands,
    deleted,
    released,
    storedAssets,
    logged,
    themeUpdates,
    published,
    root: () => page.view(),
    get document() {
      return document;
    },
    get theme() {
      return themeValue;
    },
    setTheme(value: string) {
      themeValue = value;
    },
    /** What the host offers as bases on the next read. */
    setBases(value: PluginReaderThemeBase[]) {
      bases = value;
    },
    /** The host patches `ctx.locale` in place when the app language changes. */
    setLocale(value: string) {
      (ctx as { locale: string }).locale = value;
    },
    cancel() {
      picked = false;
    },
    failWrite() {
      failWrite = true;
    },
    failImage() {
      failImage = true;
    },
    failOpen(error: unknown) {
      openFailure = error;
    },
    failSettingsRead() {
      failRead = true;
    },
    failSettingsUpdate() {
      failUpdate = true;
    },
    async emitSettings(observation: unknown = { source: "local", origin: null, status: "ready" }) {
      await Promise.all(
        observers.filter((observer) => !observer.disposed).map((observer) => observer.handler(observation)),
      );
    },
    retire() {
      active.clear();
    },
  };
}
async function themesSection(f: ReturnType<typeof fixture>) {
  const root = await f.root();
  if (root.kind !== "detail") throw new Error("Expected detail");
  const section = root.content.find((block) => block.kind === "section");
  if (section?.kind !== "section") throw new Error("Expected section");
  return section;
}
async function listBlock(f: ReturnType<typeof fixture>) {
  const list = (await themesSection(f)).blocks.find((block) => block.kind === "list");
  if (list?.kind !== "list") throw new Error("Expected list");
  return list;
}
/** "New theme" lives on the themes section's header line (views 1.13). */
async function createAction(f: ReturnType<typeof fixture>) {
  return (await themesSection(f)).actions!.find((entry) => entry.id === "create")!;
}
async function action(view: PluginView, id: string) {
  if (view.kind !== "detail") throw new Error("Expected detail");
  return view.actions!.find((entry) => entry.id === id)!.run();
}
/** The two halves of a view that shows the picture beside something about it. */
function besidePicture(block: PluginBlock | undefined) {
  if (block?.kind !== "columns") throw new Error("Expected columns");
  return block.cells.map((cell) => cell.blocks[0]!);
}
async function create(f: ReturnType<typeof fixture>, name: string, baseRef = "warm") {
  const result = await (await createAction(f)).run();
  if (result?.view?.kind !== "blocks") throw new Error("Expected draft blocks");
  const form = result.view.blocks[1];
  if (form?.kind !== "form") throw new Error("Expected form block");
  return form.onSubmit({ name, base: baseRef, opacity: 40, dim: 35 });
}
async function detail(f: ReturnType<typeof fixture>, name: string) {
  const list = await listBlock(f);
  return (await list.items.find((entry) => entry.title === name)!.onSelect!())!.view!;
}
async function themeForm(f: ReturnType<typeof fixture>) {
  const root = await f.root();
  if (root.kind !== "detail") throw new Error("Expected detail");
  const form = root.content[0];
  if (form?.kind !== "form") throw new Error("Expected theme form");
  return form;
}

test("multiple named themes inherit independent palettes and typography, survive reload and can be removed separately", async () => {
  const f = fixture();
  await plugin.activate(f.ctx);
  await create(f, "Paper");
  await create(f, "Night", "dark");
  expect(f.active.size).toBe(2);
  const night = [...f.active.values()].find((entry) => entry.name === "Night")!;
  expect(night.reader).toEqual(base("dark").reader);
  expect(night.polarity).toBe("dark");
  f.retire();
  await plugin.activate(f.ctx);
  expect(f.active.size).toBe(2);
  expect(f.active.get(night.id)?.readerBackground).toMatchObject({ opacity: 0.4, dim: 0.35 });
  await action(await detail(f, "Night"), "remove");
  expect([...f.active.values()].map((entry) => entry.name)).toEqual(["Paper"]);
  expect(f.deleted).toHaveLength(1);
});

test("cancel and invalid fields do not create assets or publish a theme", async () => {
  const f = fixture();
  await plugin.activate(f.ctx);
  expect(await create(f, " ")).toMatchObject({ fieldErrors: { name: expect.any(String) } });
  f.cancel();
  expect(await (await createAction(f)).run()).toBeNull();
  expect(f.document).toBeNull();
  expect(f.active.size).toBe(0);
  expect(f.handles).toHaveLength(0);
});

test("a cancelled picker stays on the list and publishes nothing", async () => {
  const f = fixture();
  await plugin.activate(f.ctx);
  f.cancel();
  expect(await (await createAction(f)).run()).toBeNull();
  expect(f.document).toBeNull();
  expect(f.active.size).toBe(0);
  expect(f.released).toHaveLength(0);
  expect(f.storedAssets).toHaveLength(0);
});

test("the draft shows the picked image, prefills its name and releases the resource exactly once", async () => {
  const f = fixture();
  await plugin.activate(f.ctx);
  const result = await (await createAction(f)).run();
  if (result?.view?.kind !== "blocks") throw new Error("Expected draft blocks");
  expect(besidePicture(result.view.blocks[0])[0]).toMatchObject({
    kind: "image",
    resourceId: "picked",
    alt: "background.png",
  });
  const form = result.view.blocks[1];
  if (form?.kind !== "form") throw new Error("Expected form");
  expect(form.fields.find((field) => field.id === "name")).toMatchObject({ value: "background" });
  expect(await form.onSubmit({ name: " ", base: "warm", opacity: 40, dim: 35 })).toMatchObject({
    fieldErrors: { name: expect.any(String) },
  });
  expect(f.released).toHaveLength(0);
  expect(await form.onSubmit({ name: "Fresh", base: "warm", opacity: 40, dim: 35 })).toMatchObject({
    navigation: "reset",
  });
  expect(f.released).toEqual(["picked"]);
  expect(f.document).toMatchObject({ version: 2, themes: [{ name: "Fresh" }] });
  await result.view.onClose?.({ reason: "reset" });
  expect(f.released).toEqual(["picked"]);
});

test("closing the draft without saving releases the picked resource once and stores nothing", async () => {
  const f = fixture();
  await plugin.activate(f.ctx);
  const result = await (await createAction(f)).run();
  if (result?.view?.kind !== "blocks") throw new Error("Expected draft blocks");
  await result.view.onClose?.({ reason: "closed" });
  await result.view.onClose?.({ reason: "closed" });
  expect(f.released).toEqual(["picked"]);
  expect(f.document).toBeNull();
  expect(f.active.size).toBe(0);
  expect(f.storedAssets).toHaveLength(0);
});

test("the list subtitle names the theme the colors come from", async () => {
  const f = fixture();
  await plugin.activate(f.ctx);
  await create(f, "Paper");
  const root = await f.root();
  if (root.kind !== "detail") throw new Error("Expected detail");
  const list = await listBlock(f);
  expect(root.content.some((block) => block.kind === "text")).toBe(false);
  const item = list.items.find((entry) => entry.title === "Paper")!;
  expect(item.subtitle).toBe("warm");
});

test("the detail shows the picture beside its saved values, with its rarer actions in the menu", async () => {
  const f = fixture();
  await plugin.activate(f.ctx);
  await create(f, "Paper");
  const view = await detail(f, "Paper");
  if (view.kind !== "detail") throw new Error("Expected detail");
  const [preview, facts] = besidePicture(view.content[0]);
  if (preview?.kind !== "image") throw new Error("Expected image preview");
  const key = [...f.storedAssets][0]!;
  expect(preview).toMatchObject({ resourceId: `asset:${key}`, alt: "background.png" });
  if (facts?.kind !== "keyValue") throw new Error("Expected keyValue");
  expect(facts.layout).toBe("inline");
  expect(facts.rows).toEqual([
    { label: "Colors from", value: "warm" },
    { label: "Image opacity", value: "40%" },
    { label: "Darkened", value: "35%" },
    { label: "Image file", value: "background.png" },
  ]);
  // A new theme is already the page color, so there is nothing to choose.
  expect(view.actions!.map((entry) => [entry.id, entry.priority])).toEqual([
    ["edit", "primary"],
    ["replace", "secondary"],
    ["remove", "secondary"],
  ]);
  expect(view.actions!.find((entry) => entry.id === "remove")!.variant).toBe("danger");
  await view.onClose?.({ reason: "closed" });
  expect(f.released[f.released.length - 1]).toBe(`asset:${key}`);
});

test("a failed preview renders a localized error and closes without releasing", async () => {
  const f = fixture();
  await plugin.activate(f.ctx);
  await create(f, "Paper");
  f.failOpen({ code: "plugin/asset-conflict" });
  const view = await detail(f, "Paper");
  if (view.kind !== "detail") throw new Error("Expected detail");
  expect(besidePicture(view.content[0])[0]).toEqual({ kind: "error", code: "plugin/asset-conflict" });
  expect(f.logged).toContainEqual({ level: "warn", event: "background.preview-failed" });
  const released = f.released.length;
  await view.onClose?.({ reason: "closed" });
  expect(f.released).toHaveLength(released);
});

test("failed persistence and corrupt image replacements keep the saved theme and release new resources", async () => {
  const f = fixture();
  await plugin.activate(f.ctx);
  await create(f, "Original");
  const before = f.document,
    original = [...f.active.values()][0];
  f.failImage();
  await expect(action(await detail(f, "Original"), "replace")).rejects.toThrow("bad image");
  expect(f.active.get(original!.id)).toBe(original!);
  f.failWrite();
  await expect(action(await detail(f, "Original"), "replace")).rejects.toThrow("write failed");
  expect(f.document).toEqual(before);
  expect(f.active.get(original!.id)).toEqual(original!);
  expect(f.handles.map((entry) => entry.disposed)).toEqual([true, true, false]);
  expect(f.deleted).toHaveLength(2);
  expect(f.released).toHaveLength(3);
});

test("editing preserves identity and image, rejects duplicate names and keeps other themes", async () => {
  const f = fixture();
  await plugin.activate(f.ctx);
  await create(f, "A");
  await create(f, "B");
  const original = [...f.active.values()][0]!;
  const result = await action(await detail(f, "A"), "edit");
  if (result?.view?.kind !== "form") throw new Error("Expected form");
  expect(await result.view.onSubmit({ name: "B", base: "dark", opacity: 30, dim: 0 })).toMatchObject({
    fieldErrors: { name: expect.any(String) },
  });
  await result.view.onSubmit({ name: "Renamed", base: "dark", opacity: 30, dim: 0 });
  expect(f.active.size).toBe(2);
  expect(f.active.get(original.id)).toMatchObject({
    name: "Renamed",
    polarity: "dark",
    readerBackground: { assetKey: original.readerBackground!.assetKey, opacity: 0.3 },
  });
  expect(f.deleted).toHaveLength(0);
});

test("legacy single-picture data keeps its selected reference and migrates on the next edit", async () => {
  const legacy = { key: "old", revision: "a".repeat(32), name: "old.png", opacity: 0.25, dim: 0 };
  const f = fixture(legacy);
  await plugin.activate(f.ctx);
  expect(f.document).toEqual(legacy);
  expect(f.active.has("picture")).toBe(true);
  await create(f, "Second");
  expect(f.document).toMatchObject({
    version: 2,
    themes: [{ id: "picture", image: { key: "old" } }, { name: "Second" }],
  });
  expect(f.active.size).toBe(2);
});

test("the page color select lists auto, bases and image themes in order and writes the global theme", async () => {
  const f = fixture();
  await plugin.activate(f.ctx);
  await create(f, "Paper");
  const form = await themeForm(f);
  const field = form.fields[0];
  if (field?.kind !== "select") throw new Error("Expected select field");
  const id = [...f.active.values()][0]!.id;
  expect(field.id).toBe("theme");
  expect(field.value).toBe(`plugin:image-background:${id}`);
  expect(field.options.map((option) => option.value)).toEqual([
    "auto",
    "warm",
    "dark",
    `plugin:image-background:${id}`,
  ]);
  expect(field.options.map((option) => option.label)).toEqual(["Auto", "warm", "dark", "Paper"]);
  expect(await form.onSubmit({ theme: "dark" })).toBeNull();
  expect(f.themeUpdates[f.themeUpdates.length - 1]).toEqual([
    { path: "reading.theme", value: "dark", target: { kind: "global" } },
  ]);
  expect(f.theme).toBe("dark");
});

test("an unknown current theme appears as an unavailable fallback option", async () => {
  const f = fixture();
  f.setTheme("plugin:other-plugin:gone");
  await plugin.activate(f.ctx);
  const form = await themeForm(f);
  const field = form.fields[0];
  if (field?.kind !== "select") throw new Error("Expected select field");
  expect(field.value).toBe("plugin:other-plugin:gone");
  expect(field.options[field.options.length - 1]).toEqual({
    value: "plugin:other-plugin:gone",
    label: "Current theme (unavailable)",
  });
});

test("a failed theme write returns a replace view with an error toast and logs the failure", async () => {
  const f = fixture();
  await plugin.activate(f.ctx);
  const form = await themeForm(f);
  f.failSettingsUpdate();
  const result = await form.onSubmit({ theme: "warm" });
  expect(result).toMatchObject({ navigation: "replace", toast: { kind: "error", code: "settings/denied" } });
  if (result && "view" in result) expect(result.view?.kind).toBe("detail");
  expect(f.logged).toContainEqual({ level: "warn", event: "background.theme-select-failed" });
  expect(f.themeUpdates).toHaveLength(0);
});

test("the image theme matching the global selection carries an in-use accessory", async () => {
  const f = fixture();
  await plugin.activate(f.ctx);
  await create(f, "A");
  await create(f, "B");
  const b = [...f.active.values()].find((entry) => entry.name === "B")!;
  f.setTheme(`plugin:image-background:${b.id}`);
  const list = await listBlock(f);
  expect(list.items.find((entry) => entry.title === "A")!.accessories).toBeUndefined();
  expect(list.items.find((entry) => entry.title === "B")!.accessories).toEqual([{ kind: "text", text: "In use" }]);
});

test("a new theme becomes the page color; editing one leaves the page color alone", async () => {
  const f = fixture();
  await plugin.activate(f.ctx);
  expect(await create(f, "A")).toMatchObject({ toast: "Your pages now use “A”" });
  const id = [...f.active.values()][0]!.id;
  expect(f.themeUpdates).toEqual([
    [{ path: "reading.theme", value: `plugin:image-background:${id}`, target: { kind: "global" } }],
  ]);
  f.setTheme("auto");
  const result = await action(await detail(f, "A"), "edit");
  if (result?.view?.kind !== "form") throw new Error("Expected form");
  await result.view.onSubmit({ name: "Renamed", base: "dark", opacity: 30, dim: 0 });
  expect(f.themeUpdates).toHaveLength(1);
  expect(f.theme).toBe("auto");
});

test("a theme not in use offers to become the page color", async () => {
  const f = fixture();
  await plugin.activate(f.ctx);
  await create(f, "A");
  f.setTheme("auto");
  const view = await detail(f, "A");
  expect(view.kind === "detail" && view.actions!.map((entry) => entry.id)).toEqual([
    "use",
    "edit",
    "replace",
    "remove",
  ]);
  expect(await action(view, "use")).toMatchObject({ navigation: "reset", toast: "Your pages now use “A”" });
  expect(f.theme).toBe(`plugin:image-background:${[...f.active.values()][0]!.id}`);
});

test("a new theme stays saved when the page color cannot be changed, and the page says why", async () => {
  const f = fixture();
  await plugin.activate(f.ctx);
  f.failSettingsUpdate();
  expect(await create(f, "A")).toMatchObject({ toast: { kind: "error", code: "settings/denied" } });
  expect(f.document).toMatchObject({ themes: [{ name: "A" }] });
});

test("a failed settings read renders an error block while the theme list stays usable", async () => {
  const f = fixture();
  await plugin.activate(f.ctx);
  await create(f, "Paper");
  f.failSettingsRead();
  const root = await f.root();
  if (root.kind !== "detail") throw new Error("Expected detail");
  expect(root.content[0]).toEqual({ kind: "error", code: "settings/read-failed" });
  const view = await detail(f, "Paper");
  if (view.kind !== "detail") throw new Error("Expected detail");
  expect(besidePicture(view.content[0])[0]).toMatchObject({ kind: "image" });
});

test("live republishes the root after a settings change and stops after disposal", async () => {
  const f = fixture();
  await plugin.activate(f.ctx);
  const root = await f.root();
  const disposable = await root.live!.subscribe({ id: "ch-1" });
  await Bun.sleep(0);
  // What changed since the page opened is shown at once.
  expect(f.published).toHaveLength(1);
  expect(f.published[0]!.revision).toBe(1);
  expect(f.published[0]!.view.kind).toBe("detail");
  expect("live" in f.published[0]!.view).toBe(false);
  expect("onClose" in f.published[0]!.view).toBe(false);
  f.setTheme("dark");
  await f.emitSettings();
  await Bun.sleep(0);
  expect(f.published).toHaveLength(2);
  disposable.dispose();
  await f.emitSettings();
  expect(f.published).toHaveLength(2);
});

test("New theme heads the themes section rather than a toolbar inside its list", async () => {
  const f = fixture();
  await plugin.activate(f.ctx);
  expect((await createAction(f)).label).toBe("New theme");
  expect((await listBlock(f)).actions).toBeUndefined();
});

test("every string has a non-empty translation for each app language", () => {
  for (const [key, bundle] of Object.entries(STRINGS)) {
    expect(bundle.default.trim(), key).not.toBe("");
    for (const locale of LOCALES) {
      const value = (bundle as Record<string, string>)[locale];
      expect(typeof value === "string" && value.trim() !== "", `${key} ${locale}`).toBe(true);
    }
  }
});

test("the manifest names and describes the plugin in each app language", () => {
  expect(Object.keys(manifest.translations).sort()).toEqual([...LOCALES].sort());
  for (const locale of LOCALES) {
    const entry = (manifest.translations as Record<string, { name: string; description: string }>)[locale]!;
    expect(entry.name.trim(), locale).not.toBe("");
    expect(entry.description.trim(), locale).not.toBe("");
  }
});

test("the command title is a bundle the host resolves after a language switch", async () => {
  const f = fixture();
  await plugin.activate(f.ctx);
  const title = f.commands.find((command) => command.id === "open")!.title;
  if (typeof title === "string") throw new Error("Expected a localized bundle");
  expect(title.default).toBe("Image Background");
  expect(Object.keys(title.translations ?? {}).sort()).toEqual([...LOCALES].sort());
  expect(title.translations?.ja).toBe("画像背景");
});

test("the page follows a language switch made after activation, beyond Chinese", async () => {
  const f = fixture();
  await plugin.activate(f.ctx);
  await create(f, "Paper");
  f.setLocale("ja");
  const root = await f.root();
  if (root.kind !== "detail") throw new Error("Expected detail");
  expect(root.title).toBe("画像背景");
  const section = await themesSection(f);
  expect(section.title).toBe("画像テーマ");
  expect(section.actions![0]!.label).toBe("新しいテーマ");
  const form = await themeForm(f);
  const field = form.fields[0];
  if (field?.kind !== "select") throw new Error("Expected select field");
  expect(field.label).toBe("ページの色");
  expect(field.options[0]!.label).toBe("自動");
  f.setLocale("fr");
  // French spaces the percent sign; the exact space character is ICU's choice.
  const fr = new Intl.NumberFormat("fr", { style: "percent" });
  const view = await detail(f, "Paper");
  const facts = view.kind === "detail" ? besidePicture(view.content[0])[1] : undefined;
  expect(facts?.kind === "keyValue" && facts.rows.slice(1, 3).map((row) => row.value)).toEqual([
    fr.format(0.4),
    fr.format(0.35),
  ]);
  expect(fr.format(0.4)).not.toBe("40%");
});

test("an empty theme list explains itself in the current language", async () => {
  const f = fixture();
  f.setLocale("ru");
  await plugin.activate(f.ctx);
  expect((await listBlock(f)).emptyText).toBe(
    "Тем с изображением пока нет. Выберите картинку, и она ляжет за текст ваших книг.",
  );
});

test("a migrated picture is named in the live language until a save writes the list", async () => {
  const legacy = { key: "old", revision: "a".repeat(32), name: "old.png", opacity: 0.25, dim: 0 };
  const f = fixture(legacy);
  await plugin.activate(f.ctx);
  const registered = f.active.get("picture")!.name;
  if (typeof registered === "string") throw new Error("Expected a localized bundle");
  expect(registered.default).toBe("Image Background");
  expect(registered.translations?.de).toBe("Hintergrundbild");
  f.setLocale("de");
  expect((await listBlock(f)).items[0]!.title).toBe("Hintergrundbild");
  await create(f, "Second");
  expect(f.document).toMatchObject({ themes: [{ id: "picture", name: "Hintergrundbild" }, { name: "Second" }] });
  // The host's theme pickers now show the written name too.
  expect(f.active.get("picture")!.name).toBe("Hintergrundbild");
  f.setLocale("en");
  expect((await listBlock(f)).items[0]!.title).toBe("Hintergrundbild");
});

test("replacing a migrated picture's image keeps the name it shows in the live language", async () => {
  const legacy = { key: "old", revision: "a".repeat(32), name: "old.png", opacity: 0.25, dim: 0 };
  const f = fixture(legacy);
  await plugin.activate(f.ctx);
  f.setLocale("de");
  await action(await detail(f, "Hintergrundbild"), "replace");
  expect(f.document).toMatchObject({ themes: [{ id: "picture", name: "Hintergrundbild" }] });
  expect(f.active.get("picture")!.name).toBe("Hintergrundbild");
});

test("a saved theme names its base from the host's current list, not its stored snapshot", async () => {
  const f = fixture();
  await plugin.activate(f.ctx);
  await create(f, "Paper");
  // The snapshot saved with the theme says "warm"; the host now names it per language.
  f.setBases([{ ...base("warm"), name: { default: "Warm", translations: { ja: "ウォーム" } } }, base("dark")]);
  f.setLocale("ja");
  expect((await listBlock(f)).items[0]!.subtitle).toBe("ウォーム");
  const view = await detail(f, "Paper");
  const facts = view.kind === "detail" ? besidePicture(view.content[0])[1] : undefined;
  if (facts?.kind !== "keyValue") throw new Error("Expected detail facts");
  expect(facts.rows[0]!.value).toBe("ウォーム");
  // A base the host no longer offers keeps the name it was saved with.
  f.setBases([base("dark")]);
  expect((await listBlock(f)).items[0]!.subtitle).toBe("warm");
});
