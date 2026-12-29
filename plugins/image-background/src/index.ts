import type {
  PluginBlock,
  PluginDisposable,
  PluginFormField,
  PluginFormValues,
  PluginModule,
  PluginReaderThemeBase,
  PluginRuntimeTheme,
  PluginText,
  PluginView,
} from "@read-aware/plugin-types";
import { localized, percent, resolveText, type StringKey, tr } from "./strings";

type ImageAsset = { key: string; revision: string; name: string };
type PickedResource = { id: string; name: string };
export type Background = {
  id: string;
  name: string;
  base: PluginReaderThemeBase;
  image: ImageAsset;
  opacity: number;
  dim: number;
};
type Saved = { version: 2; themes: Background[] };
type Legacy = ImageAsset & { opacity: number; dim: number };
const maxThemes = 12;

export function backgroundTheme(value: Background): PluginRuntimeTheme {
  return {
    id: value.id,
    name: value.name,
    polarity: value.base.polarity,
    reader: value.base.reader,
    readerBackground: {
      assetKey: value.image.key,
      assetRevision: value.image.revision,
      opacity: value.opacity,
      dim: value.dim,
    },
  };
}

const plugin: PluginModule = {
  async activate(ctx) {
    const themes = ctx.contributions.themes;
    const settingsPage = ctx.contributions.settingsPage;
    if (!themes || !settingsPage) throw new Error("Image background settings are unavailable");
    // `ctx.locale` follows the app language, so copy is resolved when a view is
    // built, never captured here; copy registered once uses `localized()`.
    const t = (key: StringKey, params?: Record<string, string>) => tr(ctx.locale, key, params);
    const label = (value: PluginText) => resolveText(ctx.locale, value);
    // A saved theme keeps a snapshot of its base; name it from the host's
    // current list so a built-in base reads in today's language, and fall back
    // to the snapshot for a base that is no longer offered.
    const baseLabel = (base: PluginReaderThemeBase, current: readonly PluginReaderThemeBase[]) =>
      label(current.find((candidate) => candidate.ref === base.ref)?.name ?? base.name);
    const pct = (fraction: number) => percent(ctx.locale, fraction);
    const code = (error: unknown) =>
      error && typeof error === "object" && "code" in error && typeof error.code === "string"
        ? error.code
        : "ipc/unknown";
    const collection = ctx.services.storage.collection("background");
    const stored = (await collection.get<Saved | Legacy>("current"))?.data;
    // Read the old single-picture record without writing during activation.
    // Keep its id so an existing Reading selection continues to resolve.
    let saved: Background[] = [];
    // The migrated picture has no name of its own until a save writes the
    // list: until then it is named "Image Background" in the live app language.
    let unnamed: Background | undefined;
    if (stored && "themes" in stored) saved = stored.themes;
    else if (stored) {
      const base = (await themes.readerBases()).find((entry) => entry.ref === "warm")!;
      unnamed = {
        id: "picture",
        name: t("title"),
        base,
        image: { key: stored.key, revision: stored.revision, name: stored.name },
        opacity: stored.opacity,
        dim: stored.dim,
      };
      saved = [unnamed];
    }
    const displayName = (entry: Background) => (entry === unnamed ? t("title") : entry.name);
    const themeOf = (value: Background): PluginRuntimeTheme =>
      value === unnamed ? { ...backgroundTheme(value), name: localized("title") } : backgroundTheme(value);
    /** Fix the migrated picture's name in the current language before the list is written. */
    const named = (values: Background[]) =>
      values.map((entry) => (entry === unnamed ? { ...entry, name: t("title") } : entry));
    const registrations = new Map<string, PluginDisposable>();
    for (const value of saved) registrations.set(value.id, await themes.register(themeOf(value)));
    /** Once a save has written the migrated picture's name, register that name in place of the localized one. */
    const settleUnnamed = async (values: Background[], registered?: Background) => {
      const migrated = unnamed;
      unnamed = undefined;
      if (!migrated) return;
      const written = values.find((entry) => entry.id === migrated.id);
      if (!written || written === registered) return;
      try {
        const registration = await themes.register(backgroundTheme(written));
        registrations.get(written.id)?.dispose();
        registrations.set(written.id, registration);
      } catch {
        // The save succeeded; the localized registration stays until the next activation.
        await ctx.services.logging.write({ level: "warn", event: "background.rename-register-failed" });
      }
    };
    let busy = false;
    const exclusive = async <T>(run: () => Promise<T>): Promise<T> => {
      if (busy) throw new Error("A theme update is already in progress");
      busy = true;
      try {
        return await run();
      } finally {
        busy = false;
      }
    };
    const assertCurrent = (previous?: Background) => {
      if (previous && saved.find((entry) => entry.id === previous.id) !== previous)
        throw new Error("This theme changed; reopen it before editing");
    };
    const persist = (values: Background[]) => collection.put("current", { version: 2, themes: values } satisfies Saved);
    const store = async (next: Background, previous?: Background) => {
      assertCurrent(previous);
      if (!previous && saved.length >= maxThemes) throw new Error("The theme limit has been reached");
      const values = named(
        previous ? saved.map((entry) => (entry.id === previous.id ? next : entry)) : [...saved, next],
      );
      const nextRegistration = await themes.register(backgroundTheme(next));
      try {
        await persist(values);
      } catch (error) {
        try {
          if (previous) {
            const restored = await themes.register(themeOf(previous));
            registrations.get(previous.id)?.dispose();
            registrations.set(previous.id, restored);
          }
        } finally {
          nextRegistration.dispose();
        }
        throw error;
      }
      registrations.get(next.id)?.dispose();
      registrations.set(next.id, nextRegistration);
      saved = values;
      await settleUnnamed(values, next);
    };
    const removeAsset = async (image: ImageAsset) => {
      try {
        await ctx.services.resources.assets.delete(image.key, image.revision);
      } catch {
        // The saved theme change succeeded; report cleanup separately.
        await ctx.services.logging.write({ level: "warn", event: "background.asset-cleanup-failed" });
      }
    };
    const releaseFailed = async () => {
      await ctx.services.logging.write({ level: "warn", event: "background.preview-release-failed" });
    };
    const pickImage = () =>
      ctx.services.resources.pick({ extensions: ["png", "jpg", "jpeg", "webp"], multiple: false });
    const imageThemeRef = (entry: Pick<Background, "id">) => `plugin:image-background:${entry.id}`;
    const currentTheme = async () =>
      String((await ctx.domains.settings.queries.read("reading.theme", { kind: "global" })).value);
    const selectTheme = (ref: string) =>
      ctx.domains.settings.commands.update([{ path: "reading.theme", value: ref, target: { kind: "global" } }]);
    /** Make a saved theme the page color; the theme stays saved when that fails, and the page says why. */
    const wear = async (entry: Background) => {
      try {
        await selectTheme(imageThemeRef(entry));
        return t("nowInUse", { name: displayName(entry) });
      } catch (error) {
        await ctx.services.logging.write({ level: "warn", event: "background.theme-select-failed" });
        return { kind: "error" as const, code: code(error) };
      }
    };
    /** Store a picked resource as a private asset and persist the theme; clean up on failure. */
    const saveFromResource = async (
      resource: PickedResource,
      draft: Omit<Background, "image">,
      previous?: Background,
    ) => {
      let image: ImageAsset | undefined;
      try {
        const receipt = await ctx.services.resources.assets.store(resource.id, {
          key: `picture-${crypto.randomUUID()}`,
          expectedRevision: null,
          name: resource.name,
        });
        image = { key: receipt.asset.key, revision: receipt.asset.revision, name: receipt.asset.name };
        const next = { ...draft, image };
        await store(next, previous);
        if (previous) await removeAsset(previous.image);
        // A new theme was made to be read with; a changed one keeps whatever use it had.
        const toast = previous ? t("themeSaved") : await wear(next);
        return { view: await root(), navigation: "reset" as const, toast };
      } catch (error) {
        if (image && !saved.some((entry) => entry.image.key === image!.key)) await removeAsset(image);
        throw error;
      }
    };
    const saveWithImage = async (draft: Omit<Background, "image">, previous: Background) => {
      assertCurrent(previous);
      const resource = (await pickImage()).resources[0];
      if (!resource) return;
      try {
        return await saveFromResource(resource, draft, previous);
      } finally {
        await ctx.services.resources.release(resource.id);
      }
    };
    const themeFields = (bases: PluginReaderThemeBase[], name: string, previous?: Background): PluginFormField[] => [
      { id: "name", kind: "text", label: t("themeName"), value: name },
      {
        id: "base",
        kind: "select",
        label: t("baseTheme"),
        value: previous?.base.ref ?? "warm",
        options: bases.map((base) => ({ value: base.ref, label: label(base.name) })),
        helperText: t("baseThemeHelp"),
      },
      {
        id: "opacity",
        kind: "number",
        label: t("opacityField"),
        value: (previous?.opacity ?? 0.25) * 100,
        min: 0,
        max: 100,
        step: 5,
        helperText: t("opacityHelp"),
      },
      {
        id: "dim",
        kind: "number",
        label: t("dimField"),
        value: (previous?.dim ?? 0) * 100,
        min: 0,
        max: 100,
        step: 5,
        helperText: t("dimHelp"),
      },
    ];
    const checkFields = (
      values: PluginFormValues,
      bases: PluginReaderThemeBase[],
      previous?: Background,
    ): { draft: Omit<Background, "image"> } | { errors: Record<string, string> } => {
      assertCurrent(previous);
      const name = String(values.name ?? "").trim();
      const errors: Record<string, string> = {};
      if (!name || name.length > 80) errors.name = t("nameInvalid");
      if (
        saved.some(
          (entry) => entry.id !== previous?.id && displayName(entry).toLocaleLowerCase() === name.toLocaleLowerCase(),
        )
      )
        errors.name = t("nameTaken");
      const base =
        previous?.base.ref === values.base ? previous.base : bases.find((entry) => entry.ref === values.base);
      if (!base) errors.base = t("baseMissing");
      const opacity = Number(values.opacity),
        dim = Number(values.dim);
      for (const [key, value] of Object.entries({ opacity, dim }))
        if (!Number.isFinite(value) || value < 0 || value > 100) errors[key] = t("valueRange");
      if (Object.keys(errors).length) return { errors };
      return {
        draft: {
          id: previous?.id ?? `picture-${crypto.randomUUID()}`,
          name,
          base: base!,
          opacity: opacity / 100,
          dim: dim / 100,
        },
      };
    };
    const edit = async (previous: Background): Promise<PluginView> => {
      const bases = await themes.readerBases();
      // A saved snapshot remains editable even if its source plugin is disabled.
      if (!bases.some((base) => base.ref === previous.base.ref)) bases.push(previous.base);
      return {
        kind: "form",
        title: t("editTheme"),
        submitLabel: t("save"),
        fields: themeFields(bases, displayName(previous), previous),
        onSubmit: (values) =>
          exclusive(async () => {
            const checked = checkFields(values, bases, previous);
            if ("errors" in checked) return { fieldErrors: checked.errors };
            await store({ ...checked.draft, image: previous.image }, previous);
            return { view: await root(), navigation: "reset" as const, toast: t("themeSaved") };
          }),
      };
    };
    const draft = async (resource: PickedResource): Promise<PluginView> => {
      const bases = await themes.readerBases();
      let released = false;
      const release = async () => {
        if (released) return;
        released = true;
        await ctx.services.resources.release(resource.id);
      };
      const releaseQuietly = () => release().catch(releaseFailed);
      return {
        kind: "blocks",
        title: t("newImageTheme"),
        blocks: [
          {
            kind: "columns",
            align: "center",
            cells: [
              { blocks: [{ kind: "image", resourceId: resource.id, alt: resource.name, aspectRatio: 16 / 10 }] },
              { blocks: [{ kind: "text", text: t("pictureHint"), tone: "muted" }] },
            ],
          },
          {
            kind: "form",
            submitLabel: t("saveAndUse"),
            fields: themeFields(bases, resource.name.replace(/\.[^.]+$/, "")),
            onSubmit: (values) =>
              exclusive(async () => {
                const checked = checkFields(values, bases);
                if ("errors" in checked) return { fieldErrors: checked.errors };
                const result = await saveFromResource(resource, checked.draft);
                await releaseQuietly();
                return result;
              }),
          },
        ],
        onClose: () => releaseQuietly(),
      };
    };
    const detail = async (value: Background): Promise<PluginView> => {
      let preview: PluginBlock;
      let previewId: string | undefined;
      try {
        const resource = await ctx.services.resources.assets.open(value.image.key, value.image.revision);
        previewId = resource.id;
        preview = { kind: "image", resourceId: resource.id, alt: value.image.name, aspectRatio: 16 / 10 };
      } catch (error) {
        await ctx.services.logging.write({ level: "warn", event: "background.preview-failed" });
        preview = { kind: "error", code: code(error) };
      }
      const [bases, current] = await Promise.all([
        themes.readerBases(),
        // Unknown, it only means the way to use the theme is offered.
        currentTheme().catch(() => null),
      ]);
      return {
        kind: "detail",
        title: displayName(value),
        content: [
          {
            kind: "columns",
            cells: [
              { blocks: [preview] },
              {
                blocks: [
                  {
                    kind: "keyValue",
                    layout: "inline",
                    rows: [
                      { label: t("baseTheme"), value: baseLabel(value.base, bases) },
                      { label: t("imageOpacity"), value: pct(value.opacity) },
                      { label: t("dimming"), value: pct(value.dim) },
                      { label: t("imageFile"), value: value.image.name },
                    ],
                  },
                ],
              },
            ],
          },
        ],
        actions: [
          ...(current === imageThemeRef(value)
            ? []
            : [
                {
                  id: "use",
                  label: t("use"),
                  icon: "check",
                  variant: "solid" as const,
                  priority: "primary" as const,
                  run: async () => ({ toast: await wear(value), view: await root(), navigation: "reset" as const }),
                },
              ]),
          {
            id: "edit",
            label: t("editTheme"),
            icon: "sliders-horizontal",
            priority: "primary",
            run: async () => ({ view: await edit(value) }),
          },
          {
            id: "replace",
            label: t("replaceImage"),
            icon: "image",
            priority: "secondary",
            run: () => exclusive(() => saveWithImage({ ...value, name: displayName(value) }, value)),
          },
          {
            id: "remove",
            label: t("deleteTheme"),
            icon: "trash",
            variant: "danger",
            priority: "secondary",
            run: () =>
              exclusive(async () => {
                assertCurrent(value);
                const next = named(saved.filter((entry) => entry.id !== value.id));
                await persist(next);
                registrations.get(value.id)?.dispose();
                registrations.delete(value.id);
                saved = next;
                await settleUnnamed(next);
                await removeAsset(value.image);
                return {
                  view: await root(),
                  navigation: "reset" as const,
                  toast: t("themeDeleted"),
                };
              }),
          },
        ],
        onClose: previewId ? () => ctx.services.resources.release(previewId).catch(releaseFailed) : undefined,
      };
    };
    const list = async (): Promise<PluginView> => {
      const bases = await themes.readerBases();
      let current: string | undefined;
      let pageColor: PluginBlock;
      try {
        current = await currentTheme();
        const options = [
          { value: "auto", label: t("auto") },
          ...bases.map((base) => ({ value: base.ref, label: label(base.name) })),
          ...saved.map((entry) => ({ value: imageThemeRef(entry), label: displayName(entry) })),
        ];
        if (!options.some((option) => option.value === current))
          options.push({ value: current, label: t("currentUnavailable") });
        pageColor = {
          kind: "form",
          submitMode: "change",
          fields: [
            {
              id: "theme",
              kind: "select",
              label: t("pageColor"),
              helperText: t("pageColorHelp"),
              value: current,
              options,
            },
          ],
          onSubmit: async (values) => {
            try {
              await selectTheme(String(values.theme));
              return null;
            } catch (error) {
              await ctx.services.logging.write({ level: "warn", event: "background.theme-select-failed" });
              return {
                view: await root(),
                navigation: "replace" as const,
                toast: { kind: "error" as const, code: code(error) },
              };
            }
          },
        };
      } catch (error) {
        pageColor = { kind: "error", code: code(error) };
      }
      return {
        kind: "detail",
        title: t("title"),
        content: [
          pageColor,
          {
            kind: "section",
            title: t("imageThemes"),
            // Views 1.13: "New theme" sits on the section's header line.
            actions:
              saved.length < maxThemes
                ? [
                    {
                      id: "create",
                      label: t("newTheme"),
                      icon: "plus",
                      priority: "primary" as const,
                      run: async () => {
                        const resource = (await pickImage()).resources[0];
                        if (!resource) return null;
                        try {
                          return { view: await draft(resource) };
                        } catch (error) {
                          // The draft view never mounted, so its onClose cannot release the pick.
                          await ctx.services.resources.release(resource.id).catch(releaseFailed);
                          throw error;
                        }
                      },
                    },
                  ]
                : [],
            blocks: [
              {
                kind: "list",
                items: saved.map((entry) => ({
                  id: entry.id,
                  title: displayName(entry),
                  subtitle: baseLabel(entry.base, bases),
                  icon: "image",
                  accessories:
                    current === imageThemeRef(entry) ? [{ kind: "text" as const, text: t("inUse") }] : undefined,
                  onSelect: async () => ({ view: await detail(entry) }),
                })),
                emptyText: t("empty"),
              },
            ],
          },
        ],
      };
    };
    const root = async (): Promise<PluginView> => ({
      ...(await list()),
      live: {
        subscribe(channel) {
          let active = true,
            revision = 0;
          const subscription = ctx.domains.settings.queries.observe(
            { section: "reading", target: { kind: "global" } },
            async (_observation, delivery) => {
              if (!active) return;
              const reaction = ctx.withEvent(delivery);
              try {
                const view = await list();
                if (active) await reaction.services.ui.publishView(channel, { revision: ++revision, view });
              } catch {
                await reaction.services.logging.write({ level: "warn", event: "background.theme-publish-failed" });
              }
            },
          );
          return {
            dispose() {
              if (!active) return;
              active = false;
              subscription.dispose();
            },
          };
        },
      },
    });
    settingsPage.register({ view: root });
    ctx.contributions.commands.register({
      id: "open",
      title: localized("title"),
      icon: "image",
      run: async () => ({ view: await root() }),
    });
  },
};
export default plugin;
