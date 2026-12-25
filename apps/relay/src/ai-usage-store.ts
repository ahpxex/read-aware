/**
 * AiUsageStore over the same D1-shaped database as the account store: one
 * upsert-increment per completed AI request, one point read per admission
 * check. Rows are (meter, UTC month) — a new month is a new row, so the
 * monthly reset is a calendar fact, not a job. An account's own rows go with
 * it; an App Store subscription's stay, since the subscription does.
 */
import type { D1Like } from "./account-store";
import type { AiMeter, AiUsageStore } from "./ports";

/** Fixed identifiers per kind of meter: neither ever comes from input. */
const TABLES = {
  account: { table: "ai_usage", key: "account_id" },
  subscription: { table: "app_store_ai_usage", key: "subscription" },
} as const satisfies Record<AiMeter["kind"], { table: string; key: string }>;

export class SqlAiUsageStore implements AiUsageStore {
  constructor(private db: D1Like) {}

  async usedMicroUsd(meter: AiMeter, month: string): Promise<number> {
    const { table, key } = TABLES[meter.kind];
    const row = await this.db
      .prepare(`SELECT micro_usd FROM ${table} WHERE ${key} = ?1 AND month = ?2`)
      .bind(meter.id, month)
      .first<{ micro_usd: number }>();
    return row ? Number(row.micro_usd) : 0;
  }

  async add(meter: AiMeter, month: string, microUsd: number): Promise<void> {
    const { table, key } = TABLES[meter.kind];
    await this.db
      .prepare(
        `INSERT INTO ${table} (${key}, month, micro_usd, requests)
         VALUES (?1, ?2, ?3, 1)
         ON CONFLICT (${key}, month)
         DO UPDATE SET micro_usd = micro_usd + ?3, requests = requests + 1`,
      )
      .bind(meter.id, month, microUsd)
      .run();
  }
}
