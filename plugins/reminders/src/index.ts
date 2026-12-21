/**
 * Reminders, as a built-in plugin: Settings → Reminders (the reminders, what
 * this device missed, its reading notifications, and how it notifies and
 * rings) and the Agent's reminder tools.
 *
 * It holds `reminders:manage`, so the host rings reminders and sends reading
 * notifications on a device only while this plugin runs there; disabling it
 * silences them without touching the reminders themselves, which are library
 * data. The ringing itself stays in the native shell.
 */
import type { PluginModule } from "@read-aware/plugin-types";
import { localized } from "./strings";
import { registerReminderTools } from "./tools";
import { createReminderViews } from "./views";

const plugin: PluginModule = {
  activate(ctx) {
    const settingsPage = ctx.contributions.settingsPage;
    if (!settingsPage) throw new Error("Reminders settings are unavailable");
    const { root } = createReminderViews(ctx);
    settingsPage.register({ view: root });
    ctx.contributions.commands.register({
      id: "open",
      title: localized("title"),
      icon: "bell",
      run: async () => ({ view: await root() }),
    });
    registerReminderTools(ctx);
  },
};
export default plugin;
