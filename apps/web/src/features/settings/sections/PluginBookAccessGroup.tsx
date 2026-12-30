/**
 * A plugin's book access on its settings page (docs/plugins/plugin-system.md,
 * "Book Object Access"): the grant the host enforces, edited as a draft and
 * applied with Save (there once something changed), which drains and restarts the plugin.
 */
import { Button, Caption, InlineError, Plate, SettingsGroup } from "@read-aware/ui";
import { useTranslation } from "@/i18n";
import { type InstalledPlugin, PluginBookAccessSelector, type PluginBookOption } from "@/features/plugins";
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
    <SettingsGroup>
      <PluginBookAccessSelector
        layout="rows"
        hint={t("settings.bookAccess.description")}
        value={editor.draft}
        books={books}
        disabled={editor.busy}
        onChange={editor.change}
      />
      {(editor.legacy || editor.failed) && (
        <Plate.Block className="pt-0">
          {editor.legacy && (
            <Caption className="block leading-5 text-fg-subtle">{t("settings.bookAccess.legacy")}</Caption>
          )}
          {editor.failed && <InlineError compact>{t("settings.bookAccess.updateFailed")}</InlineError>}
        </Plate.Block>
      )}
      {(editor.dirty || editor.busy) && (
        <div className="flex justify-end pb-2">
          <Button
            size="xs"
            disabled={editor.busy || !editor.valid}
            aria-busy={editor.busy}
            onClick={() => void editor.save()}
          >
            {editor.busy ? t("settings.bookAccess.saving") : t("settings.bookAccess.save")}
          </Button>
        </div>
      )}
    </SettingsGroup>
  );
}
