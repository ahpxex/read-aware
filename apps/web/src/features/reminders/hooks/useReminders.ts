import { useSyncExternalStore } from "react";
import { remindersStore, type RemindersSnapshot } from "../lib/reminders-store";

/** The reminders, what this device missed, and its notification permission. */
export function useReminders(): RemindersSnapshot {
  return useSyncExternalStore(remindersStore.subscribe, remindersStore.snapshot, remindersStore.snapshot);
}
