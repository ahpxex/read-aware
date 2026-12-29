/**
 * Boot-hydrated snapshots of the SQLite-backed interim projections that
 * feature code reads SYNCHRONOUSLY (vocabulary notebook, reading-time
 * stats) — the same design as `localKV`: hydrate once before the app module
 * graph evaluates, read from memory, write through fire-and-forget.
 *
 * Also owns the one-time app_kv → SQLite migration for both stores
 * (migration wave 4; see hydrateLocalStore). Desktop-only — in the browser
 * shell the feature libs keep their localStorage fallbacks.
 */
import { invoke } from "./ipc";
import { runDomainWrite } from "./domain-write-gate";
import { isTauri } from "./environment";
import { createLogger } from "./logger";
import { flushPendingReadingSessions } from "./reading-session";

const log = createLogger("interim-projections");

const VOCABULARY_KV_KEY = "read-aware-vocabulary";
const READING_STATS_KV_KEY = "read-aware-reading-stats";

/**
 * The two legacy blobs these migrations consume, handed in by the kv store.
 *
 * Taking them as a parameter (rather than importing `localKV`) keeps the
 * dependency one-way: the store owns the kv and calls this module, not both.
 */
export type LegacyKvAccess = {
  read(key: string): string | null;
  clear(key: string): void;
};

/** Wire shape of the Rust `ReadingTimeWire` (camelCase serde). */
export type ReadingTimeWire = {
  totals: { bookId: string; totalMs: number; firstStartedAt?: number | null; lastReadAt?: number | null }[];
  daily: { bookId: string; localDay: string; ms: number }[];
  hourly: { bookId: string; localHour: number; ms: number }[];
  /** This device's sessions still open: in none of the sums above until they close. */
  open: { bookId: string; localDay: string; localHour: number; ms: number; startedAt: number; lastAt: number }[];
};

let readingTime: ReadingTimeWire = { totals: [], daily: [], hourly: [], open: [] };
/** Why the boot snapshot holds no reading time: its read failed. */
let readingTimeFailure: { error: unknown } | null = null;

// ─── One-time app_kv → SQLite migrations ─────────────────────────────────────

type LegacyVocabularyItem = {
  id: string;
  term: string;
  language: string;
  entry: unknown;
  context?: string;
  bookId?: string;
  bookTitle?: string;
  addedAt: number;
};

/**
 * Pre-v9 vocabulary blobs go straight into the built-in vocabulary plugin's
 * document collection (bootstrap write into its namespace — the one place the
 * app writes plugin documents on a plugin's behalf).
 */
async function migrateVocabularyKv(kv: LegacyKvAccess): Promise<void> {
  const raw = kv.read(VOCABULARY_KV_KEY);
  if (!raw) return;
  try {
    const items = JSON.parse(raw) as LegacyVocabularyItem[];
    if (Array.isArray(items)) {
      for (const item of items) {
        await invoke("plugin_docs_put", {
          pluginId: "dictionary",
          collection: "words",
          id: item.id,
          json: JSON.stringify({
            term: item.term,
            language: item.language,
            entry: item.entry ?? null,
            context: item.context,
            bookTitle: item.bookTitle,
            addedAt: new Date(item.addedAt).toISOString(),
          }),
          bookId: item.bookId,
          anchor: null,
        });
      }
    }
    kv.clear(VOCABULARY_KV_KEY);
  } catch (err) {
    log.error("vocabulary import failed; will retry next launch", err);
  }
}

type LegacyBookStats = {
  bookId: string;
  firstStartedAt: number | null;
  lastReadAt: number | null;
  totalMs: number;
  daily: Record<string, number>;
  byHour: number[];
};

async function migrateReadingStatsKv(kv: LegacyKvAccess): Promise<void> {
  const raw = kv.read(READING_STATS_KV_KEY);
  if (!raw) return;
  try {
    const store = JSON.parse(raw) as Record<string, LegacyBookStats>;
    const books = Object.values(store ?? {});
    if (books.length > 0) {
      const wire: ReadingTimeWire = {
        totals: books.map((book) => ({
          bookId: book.bookId,
          totalMs: book.totalMs,
          firstStartedAt: book.firstStartedAt,
          lastReadAt: book.lastReadAt,
        })),
        daily: books.flatMap((book) =>
          Object.entries(book.daily ?? {}).map(([localDay, ms]) => ({
            bookId: book.bookId,
            localDay,
            ms,
          })),
        ),
        hourly: books.flatMap((book) =>
          (book.byHour ?? []).flatMap((ms, localHour) => (ms > 0 ? [{ bookId: book.bookId, localHour, ms }] : [])),
        ),
        open: [],
      };
      await invoke("reading_time_import", { wire });
    }
    kv.clear(READING_STATS_KV_KEY);
  } catch (err) {
    log.error("reading-time import failed; will retry next launch", err);
  }
}

/**
 * Migrate any remaining app_kv blobs, then hydrate the snapshots. MUST run
 * before the app module graph evaluates (same contract as
 * hydrateLocalStore, which calls this).
 */
export async function hydrateInterimProjections(kv: LegacyKvAccess): Promise<void> {
  if (!isTauri()) return;
  return runDomainWrite(async () => {
    await migrateVocabularyKv(kv);
    await migrateReadingStatsKv(kv);
    // Wave 5: the retired core vocabulary projection moves into the built-in
    // dictionary plugin's document collection (idempotent; empty second run).
    try {
      const moved = await invoke<number>("vocabulary_migrate_to_plugin_documents");
      if (moved > 0) log.info(`moved ${moved} vocabulary entries to the plugin`);
    } catch (err) {
      log.error("vocabulary handoff failed; will retry next launch", err);
    }
    // Sessions a crash left open become their events BEFORE the projections
    // are read, so the boot snapshot already includes that time and position.
    await flushPendingReadingSessions();
    try {
      readingTime = await invoke<ReadingTimeWire>("reading_time_load");
      readingTimeFailure = null;
    } catch (err) {
      // Empty is not the reading time: surfaces say it is unread until a later read succeeds.
      log.error("hydrate failed; the reading time is unread", err);
      readingTimeFailure = { error: err };
    }
  });
}

// ─── Reading-time (boot snapshot) ────────────────────────────────────────────

/** The boot snapshot — live truth after boot is the readingStatsAtom. */
export function getReadingTimeSnapshot(): ReadingTimeWire {
  return readingTime;
}

/** Why the boot snapshot holds no reading time: what its read threw; null when it was read. */
export function getReadingTimeHydrateFailure(): { error: unknown } | null {
  return readingTimeFailure;
}

/** Fresh read from SQLite (async consumers, e.g. the reading domain). */
export async function loadReadingTime(): Promise<ReadingTimeWire> {
  if (!isTauri()) return readingTime;
  return invoke<ReadingTimeWire>("reading_time_load");
}
