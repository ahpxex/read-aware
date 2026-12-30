import type { InstalledPlugin } from "@/features/plugins";
import { useTranslation } from "@/i18n";

/** Under a plugin's description, in small print: its version, whether it came with the app, and who made it. */
export function PluginFacts({ plugin }: { plugin: InstalledPlugin }) {
  const { t } = useTranslation("plugins");
  const facts = [
    // A plugin listed without a readable manifest has no version to show.
    !plugin.manifestUnread && `v${plugin.manifest.version}`,
    plugin.builtin && t("settings.builtin"),
    plugin.manifest.author,
  ].filter(Boolean);
  if (facts.length === 0) return null;
  return <span className="mt-1 block text-caption text-fg-subtle tabular-nums">{facts.join(" · ")}</span>;
}
