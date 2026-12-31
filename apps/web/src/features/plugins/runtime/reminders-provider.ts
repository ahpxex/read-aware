/**
 * Whether reminders are provided on this device, published for the native
 * shell (`REMINDERS_PROVIDER_KEY`). Reminders and reading notifications are a
 * plugin's feature: the shell rings and sends them only while an enabled
 * plugin holding `reminders:manage` (built-in only) runs here without an
 * error. The host decides on that permission alone, never on a plugin id.
 * The reminders themselves are library data and stay either way.
 */
import { getDefaultStore } from "jotai";
import { actorFromEvent, eventCause, type DomainActor } from "@/platform/domain-actor";
import { reminderDelivery } from "@/platform/reminder-delivery";
import type { InstalledPlugin } from "../lib/plugin-types";
import { installedPluginsAtom } from "../state/installed-plugins";

/** The plugin that provides reminders here: the first installed one that is
 * enabled, has no error and declares `reminders:manage`; null when none does. */
export function remindersProvider(plugins: readonly InstalledPlugin[]): InstalledPlugin | null {
  return (
    plugins.find(
      (plugin) => plugin.enabled && !plugin.error && (plugin.manifest.permissions ?? []).includes("reminders:manage"),
    ) ?? null
  );
}

/** Some installed plugin provides reminders (`remindersProvider`). */
export function remindersProvided(plugins: readonly InstalledPlugin[]): boolean {
  return remindersProvider(plugins) !== null;
}

type Store = Pick<ReturnType<typeof getDefaultStore>, "get" | "sub">;
type Publish = (provided: boolean, actor: DomainActor) => void;

/**
 * Publish now, then whenever the installed plugins change, but only a changed
 * answer. Call once plugins are initialized: before that nothing runs yet, and
 * the shell keeps its last answer (absent reads as provided). Returns the stop.
 */
export function publishRemindersProvider(
  store: Store = getDefaultStore(),
  publish: Publish = (provided, actor) => reminderDelivery.publishRemindersProvided(provided, actor),
): () => void {
  let published: boolean | undefined;
  const update = () => {
    const plugins = store.get(installedPluginsAtom);
    const provided = remindersProvided(plugins);
    if (provided === published) return;
    published = provided;
    // The change that caused it, when the list carries one (setInstalledPlugins stamps it).
    publish(provided, eventCause(plugins) ? actorFromEvent(plugins) : "system");
  };
  update();
  return store.sub(installedPluginsAtom, update);
}
