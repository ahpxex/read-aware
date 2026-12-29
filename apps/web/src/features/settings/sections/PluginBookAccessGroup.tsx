/**
 * A plugin's book access on its settings page (docs/plugins/plugin-system.md,
 * "Book Object Access"): the grant the host enforces, edited as a draft and
 * applied with Save (there once something changed), which drains and restarts the plugin.
 */
import { Button, Caption, InlineError } from "@read-aware/ui";
import { useTranslation } from "@/i18n";
import { type InstalledPlugin, PluginBookAccessSelector, type PluginBookOption } from "@/features/plugins";
import { SettingsGroup } from "../components/SettingsGroup";
import { type PluginBookAccessUpdate, usePluginBookAccessEditor } from "../hooks/usePluginBookAccessEditor";

type PluginBookAccessGroupProps = {
  plugin: InstalledPlugin;
  books: readonly PluginBookOption[];
  /** Injected by stories and tests; the host's update by default. */
  update?: PluginBookAccessUpdate;
};

export function PluginBookAccessGroup({ plugin, books, update }: PluginBookAccessGroupProps) {
  const { t } = useTranslation("plugins");
  const editor = usePluginBookAccessEditor(plugin, books, update);
  return (
    <SettingsGroup title={t("settings.bookAccess.label")} description={t("settings.bookAccess.description")}>
      <div className="flex flex-col gap-3">
        {editor.legacy && <Caption className="leading-5 text-fg-muted">{t("settings.bookAccess.legacy")}</Caption>}
        <PluginBookAccessSelector
          hideLabel
          value={editor.draft}
          books={books}
          disabled={editor.busy}
          onChange={editor.change}
        />
        {editor.failed && <InlineError>{t("settings.bookAccess.updateFailed")}</InlineError>}
        {(editor.dirty || editor.busy) && (
          <div className="flex justify-end">
            <Button
              size="sm"
              disabled={editor.busy || !editor.valid}
              aria-busy={editor.busy}
              onClick={() => void editor.save()}
            >
              {editor.busy ? t("settings.bookAccess.saving") : t("settings.bookAccess.save")}
            </Button>
          </div>
        )}
      </div>
    </SettingsGroup>
  );
}
