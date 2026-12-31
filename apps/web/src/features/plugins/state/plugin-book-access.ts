/** Which books each plugin was given, on this device. */
import { AppError } from "@read-aware/core";
import { causalActor, type DomainActor } from "@/platform/domain-actor";
import { localKV } from "@/platform/local-store";
import { settled } from "@/platform/write-settlement";
import type { PluginBookAccess } from "../lib/plugin-types";

const BOOK_ACCESS_KEY = "read-aware-plugins-book-access";
export const PLUGIN_BOOK_ACCESS_STATE_INVALID = "plugin/object-access-state-invalid";

type PluginBookAccessSource = "legacy-domain" | "user";
export type StoredPluginBookAccess = {
  grant: PluginBookAccess;
  source: PluginBookAccessSource;
};

function readBookAccessMap(): Record<string, unknown> {
  const raw = localKV.getItem(BOOK_ACCESS_KEY);
  if (raw === null) return Object.create(null) as Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return Object.assign(Object.create(null), parsed) as Record<string, unknown>;
    }
  } catch {
    /* Invalid saved authority must never become a broad legacy grant. */
  }
  throw new AppError("plugin/invalid-input", "Saved plugin book grants are invalid");
}

function normalizeBookAccess(value: unknown): PluginBookAccess | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const candidate = value as { mode?: unknown; bookId?: unknown };
  if (candidate.mode === "all" || candidate.mode === "current") return { mode: candidate.mode };
  if (
    candidate.mode === "book" &&
    typeof candidate.bookId === "string" &&
    candidate.bookId.trim() &&
    candidate.bookId.length <= 512
  ) {
    return { mode: "book", bookId: candidate.bookId };
  }
  return null;
}

/** Only an absent entry is a legacy broad grant; malformed saved grants fail closed. */
export function getPluginBookAccess(id: string): StoredPluginBookAccess {
  const map = readBookAccessMap();
  if (!Object.hasOwn(map, id)) return { grant: { mode: "all" }, source: "legacy-domain" };
  const grant = normalizeBookAccess(map[id]);
  if (!grant) throw new AppError("plugin/invalid-input", "Saved plugin book grant is invalid");
  return { grant, source: "user" };
}

// Different plugins share one persisted map. Read it only after the previous
// write settles, including rollback after a failed native commit.
let bookAccessWriteTail: Promise<void> = Promise.resolve();
function writeBookAccess(id: string, grant: PluginBookAccess | null, origin: DomainActor): Promise<void> {
  origin = causalActor(origin);
  const work = bookAccessWriteTail.then(() => {
    const map = readBookAccessMap();
    if (grant) map[id] = grant;
    else delete map[id];
    return localKV.setItemAsync(BOOK_ACCESS_KEY, JSON.stringify(map), origin);
  });
  bookAccessWriteTail = settled(work);
  return work;
}

export function persistPluginBookAccess(
  id: string,
  grant: PluginBookAccess,
  origin: DomainActor = "user",
): Promise<void> {
  const captured = normalizeBookAccess(grant);
  if (!captured) return Promise.reject(new AppError("plugin/invalid-input", "Invalid plugin book grant"));
  return writeBookAccess(id, captured, origin);
}

export function forgetPluginBookAccess(id: string, origin: DomainActor = "user"): Promise<void> {
  return writeBookAccess(id, null, origin);
}
