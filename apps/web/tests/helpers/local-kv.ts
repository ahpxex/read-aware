/**
 * Device-local settings (`platform/local-store`) as a test needs them: the
 * values a flow starts from, written through the app's own KV seam the way a
 * settings commit writes them (`setLocalKVBatch` → `set_kv_batch`, which
 * `installAppDom` answers). Every reader of those keys (the settings atoms,
 * open panels) follows, as it does in the app.
 *
 * The KV snapshot is module state shared by every suite in the process: a
 * test states every key it relies on, `null` for "never set". Seed before the
 * flow starts; the seeding is one `set_kv_batch` call of its own.
 */
import { setLocalKVBatch } from "@/platform/local-store";

export function seedLocalKV(entries: Record<string, string | null>): Promise<void> {
  return setLocalKVBatch(new Map(Object.entries(entries)), "system");
}
