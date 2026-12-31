/**
 * What a plugin registers, checked where it comes in. Plugins are untyped
 * JavaScript: every contribution is read field by field into an object of the
 * host's own, so an unknown field never reaches a surface, and a wrong one is
 * refused at the call that made it, with a stable code.
 */
import { AppError } from "@read-aware/core";
import { normalizeActionState } from "./plugin-action-state";
import type {
  PluginActionState,
  PluginCommand,
  PluginComposerAction,
  PluginContextAction,
  PluginHeaderAction,
  PluginSelectionAction,
  PluginText,
  PluginUriHandler,
} from "./plugin-types";

/** The id of a contribution whose id the host builds others from, or shows in a link. */
const STRICT_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const MAX_ID_LENGTH = 128;

export const invalidInput = (message: string) => new AppError("plugin/invalid-input", message);

export const isPluginText = (value: unknown): value is PluginText =>
  typeof value === "string"
    ? value.trim() !== ""
    : typeof (value as { default?: unknown } | null)?.default === "string" &&
      (value as { default: string }).default.trim() !== "";

function fieldsOf<T>(value: unknown, what: string): Partial<T> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalidInput(`${what} must be an object`);
  return value as Partial<T>;
}

/** An id already in use by plugins in the wild: anything that names one thing on one line. */
export function requireId(value: unknown, what: string): string {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    value.length > MAX_ID_LENGTH ||
    /[\u0000-\u001f\u007f-\u009f]/u.test(value)
  )
    throw invalidInput(`${what} requires an id of 1 to ${MAX_ID_LENGTH} characters`);
  return value;
}

export function requireStrictId(value: unknown, what: string): string {
  if (typeof value !== "string" || !STRICT_ID.test(value))
    throw invalidInput(`${what} id must be lowercase letters, digits, hyphens and underscores`);
  return value;
}

export function requireText(value: unknown, what: string): PluginText {
  if (!isPluginText(value)) throw invalidInput(`${what} is required`);
  return value;
}

export function requireCallback<T>(value: T | undefined, what: string): T {
  if (typeof value !== "function") throw invalidInput(`${what} must be a function`);
  return value;
}

const iconOf = (value: unknown) => (typeof value === "string" && value ? { icon: value } : {});
const stateOf = (value: PluginActionState | undefined) =>
  value === undefined ? {} : { state: normalizeActionState(value) };

type Named = { id: string; title: PluginText; icon?: string; state?: PluginActionState };

/** What everything with a name and a place on a surface has. */
export function normalizeNamed<T extends Named>(
  value: unknown,
  what: string,
  idOf: (value: unknown, what: string) => string = requireId,
): { fields: Partial<T>; named: Named } {
  const fields = fieldsOf<T>(value, what);
  return {
    fields,
    named: {
      id: idOf(fields.id, what),
      title: requireText(fields.title, `${what} title`),
      ...iconOf(fields.icon),
      ...stateOf(fields.state),
    },
  };
}

export function normalizeSelectionAction(value: PluginSelectionAction): PluginSelectionAction {
  const { fields, named } = normalizeNamed<PluginSelectionAction>(value, "Selection action");
  return {
    ...named,
    ...(fields.passage
      ? {
          passage: {
            title: requireText(fields.passage.title, "Selection action passage title"),
            ...iconOf(fields.passage.icon),
          },
        }
      : {}),
    ...(fields.role === "lookup" ? { role: fields.role } : {}),
    ...(fields.presentation === "dialog" ? { presentation: fields.presentation } : {}),
    run: requireCallback(fields.run, "Selection action run()"),
    ...(fields.glance ? { glance: requireCallback(fields.glance, "Selection action glance()") } : {}),
  };
}

/** Where a header action's view opens; each surface has its own containers. */
function headerPresentation(
  surface: PluginHeaderAction["surface"],
  presentation: PluginHeaderAction["presentation"],
): NonNullable<PluginHeaderAction["presentation"]> {
  if (surface === "reader") return presentation === "panel" ? "panel" : "popup";
  if (surface === "shelf") return presentation ?? "popup";
  return "popup";
}

export function normalizeHeaderAction(value: PluginHeaderAction): PluginHeaderAction {
  const { fields, named } = normalizeNamed<PluginHeaderAction>(value, "Header action");
  const { surface, presentation } = fields;
  if (surface !== "shelf" && surface !== "reader" && surface !== "agent") throw invalidInput("Unknown header surface");
  if (presentation === "panel" && surface !== "reader")
    throw invalidInput("Only a reader header action opens as a panel");
  return {
    ...named,
    surface,
    presentation: headerPresentation(surface, presentation),
    view: requireCallback(fields.view, "Header action view()"),
  };
}

export function normalizeContextAction(value: PluginContextAction): PluginContextAction {
  const { fields, named } = normalizeNamed<PluginContextAction>(value, "Context action");
  if (fields.surface !== "book" && fields.surface !== "collection" && fields.surface !== "books")
    throw invalidInput("Unknown context surface");
  return {
    ...named,
    surface: fields.surface,
    ...(fields.presentation === "dialog" ? { presentation: fields.presentation } : {}),
    run: requireCallback(fields.run, "Context action run()"),
  };
}

const CHATS = ["global", "book"] as const;

export function normalizeComposerAction(value: PluginComposerAction): PluginComposerAction {
  const { fields, named } = normalizeNamed<PluginComposerAction>(value, "Composer action");
  const { chats } = fields;
  if (chats !== undefined && (!Array.isArray(chats) || !chats.length || chats.some((chat) => !CHATS.includes(chat))))
    throw invalidInput(`Composer action chats must be one or both of ${CHATS.join(", ")}`);
  return {
    ...named,
    ...(chats ? { chats: CHATS.filter((chat) => chats.includes(chat)) } : {}),
    ...(fields.presentation === "dialog" ? { presentation: fields.presentation } : {}),
    run: requireCallback(fields.run, "Composer action run()"),
  };
}

/** A command's declared default shortcut; junk shapes become none. */
function defaultShortcutOf(raw: unknown): PluginCommand["defaultShortcut"] {
  if (!raw || typeof raw !== "object") return undefined;
  const candidate = raw as { key?: unknown; mod?: unknown; alt?: unknown; shift?: unknown };
  if (typeof candidate.key !== "string" || !candidate.key.trim()) return undefined;
  return {
    key: candidate.key.length === 1 ? candidate.key.toLowerCase() : candidate.key,
    mod: candidate.mod === true || undefined,
    alt: candidate.alt === true || undefined,
    shift: candidate.shift === true || undefined,
  };
}

export function normalizeCommand(value: PluginCommand): PluginCommand {
  const { fields, named } = normalizeNamed<PluginCommand>(value, "Command");
  const defaultShortcut = defaultShortcutOf(fields.defaultShortcut);
  return {
    ...named,
    ...(typeof fields.keywords === "string" && fields.keywords ? { keywords: fields.keywords } : {}),
    ...(defaultShortcut ? { defaultShortcut } : {}),
    run: requireCallback(fields.run, "Command run()"),
  };
}

export function normalizeUriHandler(value: PluginUriHandler): PluginUriHandler {
  const fields = fieldsOf<PluginUriHandler>(value, "URI handler");
  return {
    id: requireStrictId(fields.id, "URI handler"),
    ...stateOf(fields.state),
    open: requireCallback(fields.open, "URI handler open()"),
  };
}
