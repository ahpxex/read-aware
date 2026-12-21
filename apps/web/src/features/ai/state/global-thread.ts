import { actorFromEvent, causalActor, stampEventCause, type DomainActor } from "@/platform/domain-actor";
import { atom, getDefaultStore } from "jotai";
import { onAppEvent } from "@/platform/app-events";
import { afterLocalKVWrites, localKV } from "@/platform/local-store";
import { createLogger } from "@/platform/logger";
import { isTauri } from "@/platform/environment";
import { normalizeConversationTarget } from "@read-aware/core";
import { GLOBAL_CONVERSATION_ID, isGlobalThreadId } from "../lib/conversation-store";

const ACTIVE_THREAD_KEY = "read-aware-active-global-thread";

/** JSON-encoded (the roaming contract); legacy raw strings still readable. */
function readStoredThreadId(): string {
  // Non-DOM catalog/test consumers have no preview persistence backing.
  if (!isTauri() && typeof localStorage === "undefined") return GLOBAL_CONVERSATION_ID;
  const stored = localKV.getItem(ACTIVE_THREAD_KEY);
  if (!stored) return GLOBAL_CONVERSATION_ID;
  let value = stored;
  try {
    const parsed: unknown = JSON.parse(stored);
    if (typeof parsed === "string") value = parsed;
  } catch {
    // Pre-roaming builds stored the id raw.
  }
  return isGlobalThreadId(value) ? value : GLOBAL_CONVERSATION_ID;
}

const baseAtom = atom(stampEventCause({ id: readStoredThreadId() }, "system"));
export const activeGlobalThreadSourceAtom = atom((get) => get(baseAtom));
const log = createLogger("global-thread");

/** Counts selection requests, so only the latest one's write moves the selection. */
let selectionRequests = 0;

export function selectGlobalThread(
  threadId: string,
  origin: DomainActor = "user",
  signal?: AbortSignal,
): Promise<void> {
  const source = causalActor(origin);
  const target = normalizeConversationTarget({ kind: "global", id: threadId });
  const request = ++selectionRequests;
  return afterLocalKVWrites(async () => {
    signal?.throwIfAborted();
    await localKV.setItemAsync(ACTIVE_THREAD_KEY, JSON.stringify(target.id), source);
    // A later request has already shown its own conversation.
    if (request === selectionRequests) getDefaultStore().set(baseAtom, stampEventCause({ id: target.id }, source));
  });
}

/**
 * Context 页当前的全局线程 id（跨启动记住，写入即持久化，且跨设备漫游 ——
 * 键在 roaming-preferences 的策略表里，写 KV 即自动入事件日志）。
 * Agent 页的线程面板（ThreadsPalette）与页头的新建会话写，AgentWorkspace 读 ——
 * 新建会话隔着 AppHeader 的组件树，靠这个 atom 会合。
 */
export const activeGlobalThreadAtom = atom(
  (get) => get(baseAtom).id,
  (get, set, threadId: string) => {
    const id = normalizeConversationTarget({ kind: "global", id: threadId }).id;
    // The reader's own choice shows at once, before it is stored: a message
    // typed right after "New conversation" belongs to the new conversation,
    // and sent at once it went to the previous one while the store caught up.
    set(baseAtom, stampEventCause({ id }, "user"));
    void selectGlobalThread(id).catch((error) => {
      log.warn("Could not select conversation", error);
      // Unstored, the choice would not survive a restart: show what is stored.
      // That is read back, not the thread shown before this choice: that one
      // may have been an earlier choice the store refused too. The refused
      // write has rolled the store's value back by now.
      if (get(baseAtom).id === id) set(baseAtom, stampEventCause({ id: readStoredThreadId() }, "system"));
    });
  },
);

// A pull moved the roamed selection: re-seed from the freshly-overlaid KV.
// Lifetime listener — the Context page may not be mounted when it lands.
onAppEvent("roaming-preferences-changed", (event) => {
  if (!event.keys.includes(ACTIVE_THREAD_KEY)) return;
  getDefaultStore().set(baseAtom, stampEventCause({ id: readStoredThreadId() }, actorFromEvent(event)));
});
