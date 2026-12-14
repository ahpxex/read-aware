/**
 * 记忆的产品侧存储：SQLite `memories` 表（storage.rs 迁移 v5，
 * docs/architecture/data-model.md 的 v1）。无浏览器降级 —— agent 只在桌面壳里运行，
 * 浏览器构建是纯 UI（mock transport），真跑到这里就该炸出来而不是静默降级。
 */
import { invoke } from "../../../../platform/ipc";
import type { MemoryRecord } from "@read-aware/agent";
import { normalizeMemoryPageQuery, type MemoryPageQuery, type MemoryPage } from "@read-aware/core";
import { isTauri } from "../../../../platform/environment";

export function assertDesktop(): void {
  if (!isTauri()) {
    throw new Error("Agent memory lives in the desktop SQLite store — run the desktop app.");
  }
}

/** SQLite 侧 status 恒有值；pinned 恒为布尔。与 MemoryRecord 的可选字段兼容。 */
type MemoryRow = MemoryRecord & { pinned: boolean; status: NonNullable<MemoryRecord["status"]> };

export async function listAllMemoryRows(): Promise<MemoryRecord[]> {
  assertDesktop();
  return invoke<MemoryRow[]>("memories_list_all");
}

export async function pageMemoryRows(input: MemoryPageQuery): Promise<MemoryPage> {
  assertDesktop();
  return invoke<MemoryPage>("memories_page", { query: normalizeMemoryPageQuery(input) });
}

export async function getMemoryRow(id: string): Promise<MemoryRecord | undefined> {
  assertDesktop();
  return (await invoke<MemoryRow | null>("memory_get", { id })) ?? undefined;
}
