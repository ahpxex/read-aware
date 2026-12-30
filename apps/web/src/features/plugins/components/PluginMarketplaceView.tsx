/**
 * The marketplace list as pure presentation.
 *
 * Split out of `PluginMarketplace` so the registry fetch, the consent gate and
 * the install call stay in the container: this half takes a load state and a
 * handful of callbacks, which is what lets every state it can be in — loading,
 * error, empty registry, no search matches, installed, update available,
 * bundled, installing — be rendered and reviewed on its own.
 */
import { Flag } from "@phosphor-icons/react";
import { Button, Caption, IconButton, InlineError, Plate, Spinner, Tooltip } from "@read-aware/ui";
import { formatList, useTranslation } from "@/i18n";
import { describeError } from "@/i18n/describe-error";
import { matchesPluginQuery } from "../lib/search";
import {
  pluginDescriptionText,
  pluginDisplayDescription,
  pluginDisplayName,
  pluginNameText,
  pluginTextVariants,
} from "@/i18n/plugin-text";
import { MARKETPLACE_REPO, type MarketplaceEntry, type MarketplaceLoadState } from "../runtime/marketplace";
import { permissionNameKey, type InstalledPlugin } from "../lib/plugin-types";
import { versionNewer } from "../lib/plugin-version";

type PluginMarketplaceViewProps = {
  state: MarketplaceLoadState;
  /** What is already installed, for the installed / update / bundled labels. */
  installed: InstalledPlugin[];
  /** The plugins being installed or updated, from any view (`pluginInstallsAtom`). */
  installing: ReadonlySet<string>;
  query: string;
  /** Installing needs the desktop shell; elsewhere the action is disabled. */
  desktop: boolean;
  /** Fetches the registry again: after a failure, or for what has been added since. */
  onReload: () => void;
  onInstall: (entry: MarketplaceEntry) => void;
  onReport: (entry: MarketplaceEntry) => void;
  /** The one plugin a link asked for; the search shows only it. */
  linked?: string | null;
};

export function PluginMarketplaceView({
  state,
  installed,
  installing,
  query,
  desktop,
  onReload,
  onInstall,
  onReport,
  linked = null,
}: PluginMarketplaceViewProps) {
  const { t } = useTranslation("plugins");

  if (state.status === "loading") {
    return (
      <div className="flex items-center justify-center py-12">
        <Spinner size="sm" label={t("viewer.loading")} />
      </div>
    );
  }

  if (state.status === "error") {
    // Retry only where fetching again can help; a listing the app can't read would come back the same.
    const failure = describeError(state.error, { fallback: t("settings.marketplaceError") });
    return (
      <Plate>
        <Plate.Block>
          <InlineError onRetry={failure.retryable ? onReload : undefined} retryLabel={t("settings.retry")}>
            {failure.body}
          </InlineError>
        </Plate.Block>
      </Plate>
    );
  }

  const filtered = state.entries.filter((entry) =>
    linked !== null
      ? entry.id === linked
      : matchesPluginQuery(
          query,
          ...pluginTextVariants(pluginNameText(entry)),
          entry.id,
          ...pluginTextVariants(pluginDescriptionText(entry)),
          entry.author,
        ),
  );

  const nothing =
    state.entries.length === 0
      ? t("settings.marketplaceEmpty")
      : filtered.length > 0
        ? null
        : t(linked === null ? "settings.noMatches" : "settings.linkedMissing");

  return (
    <div>
      <Plate>
        {nothing && (
          <Plate.Block>
            <Caption className="text-fg-subtle">{nothing}</Caption>
          </Plate.Block>
        )}
        {filtered.map((entry) => {
          const installedPlugin = installed.find((p) => p.manifest.id === entry.id);
          // Only a newer release is an update: a mirror's cached registry may
          // still list one older than what the auto-updater installed.
          const upToDate =
            installedPlugin !== undefined && !versionNewer(entry.version, installedPlugin.manifest.version);
          // A registry entry colliding with a bundled plugin must never offer
          // install/update: the built-in cannot be uninstalled, and installing
          // would plant a second same-id plugin beside it.
          const builtin = installedPlugin?.builtin === true;
          const permissions = entry.permissions ?? [];
          return (
            // The action stands beside the whole entry; on a phone beside its
            // name only, and the description takes the full width below.
            <div key={entry.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-4 py-2.5 sm:gap-x-6">
              <span className="col-start-1 row-start-1 flex flex-wrap items-baseline gap-x-2 max-sm:self-center">
                <span className="font-sans text-label text-fg pointer-coarse:text-sm">{pluginDisplayName(entry)}</span>
                <Caption className="text-fg-subtle">
                  {[`v${entry.version}`, entry.author].filter(Boolean).join(" · ")}
                </Caption>
              </span>
              <div className="col-span-full row-start-2 min-w-0 font-sans text-caption text-pretty text-fg-subtle pointer-coarse:text-label sm:col-span-1">
                {entry.description && <p>{pluginDisplayDescription(entry)}</p>}
                {permissions.length > 0 && (
                  <p>
                    {t("settings.needs", {
                      list: formatList(permissions.map((permission) => t(permissionNameKey(permission) as never))),
                    })}
                  </p>
                )}
              </div>
              <div className="col-start-2 row-start-1 flex items-center gap-1 pointer-coarse:gap-2 max-sm:-mr-1.5 sm:row-span-2 sm:self-center">
                {builtin ? (
                  <Caption className="text-fg-subtle">{t("settings.builtin")}</Caption>
                ) : upToDate ? (
                  <Caption className="text-fg-subtle">{t("settings.installedBadge")}</Caption>
                ) : (
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={!desktop || installing.size > 0}
                    onClick={() => onInstall(entry)}
                  >
                    {installing.has(entry.id)
                      ? t("settings.installing")
                      : installedPlugin
                        ? t("settings.update")
                        : t("settings.installFromMarketplace")}
                  </Button>
                )}
                {!builtin && (
                  <Tooltip content={t("report.action")} align="end">
                    <IconButton
                      size="sm"
                      label={t("report.actionFor", { name: pluginDisplayName(entry) })}
                      onClick={() => onReport(entry)}
                      icon={<Flag size={14} aria-hidden="true" />}
                    />
                  </Tooltip>
                )}
              </div>
            </div>
          );
        })}
      </Plate>
      <div className="mt-2.5 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1.5">
        <Caption className="text-fg-subtle">
          {t("settings.marketplaceHint")} <code className="text-eyebrow">{MARKETPLACE_REPO}</code>
        </Caption>
        <Button variant="link" className="h-auto text-caption font-normal text-fg-muted" onClick={onReload}>
          {t("settings.refresh")}
        </Button>
      </div>
    </div>
  );
}
