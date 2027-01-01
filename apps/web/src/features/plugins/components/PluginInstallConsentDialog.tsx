/**
 * The install-time disclosure gate (docs/plugins/plugin-system.md, "Consent" — installation
 * is the trust boundary): who the plugin is, the trust warning, and every
 * declared permission spelled out, before any file lands or code runs.
 */
import { useState } from "react";
import { useAtomValue } from "jotai";
import { Badge, Button, Caption, Dialog, InlineError, ScrollArea, surfaceBleedClassName } from "@read-aware/ui";
import { cn } from "@read-aware/ui/cn";
import { useTranslation } from "@/i18n";
import { parsePluginOriginPattern } from "@read-aware/core";
import { pluginBookAccessApplies } from "@/domain/plugin-book-access-offer";
import { permissionLabelKey, permissionNameKey, type PluginBookAccess } from "../lib/plugin-types";
import { pluginDisplayDescription, pluginDisplayName } from "@/i18n/plugin-text";
import { pluginInstallConsentAtom } from "../state/install-consent";
import { PluginBlockPlacesNotice } from "./PluginBlockPlacesNotice";
import { isValidPluginBookAccess, PluginBookAccessSelector } from "./PluginBookAccessSelector";

export function PluginInstallConsentDialog() {
  const { t } = useTranslation("plugins");
  const request = useAtomValue(pluginInstallConsentAtom);
  const [grant, setGrant] = useState<PluginBookAccess>(request?.currentGrant ?? { mode: "all" });
  const [busy, setBusy] = useState(false);
  const [invalid, setInvalid] = useState(false);
  // Every question starts from its own grant, in the render that first shows it. In an effect
  // the reset could still be waiting when the reader made a choice, and would widen it again.
  const [shownRequest, setShownRequest] = useState(request);
  if (request !== shownRequest) {
    setShownRequest(request);
    setGrant(request?.currentGrant ?? { mode: "all" });
    setBusy(false);
    setInvalid(false);
  }
  const manifest = request?.manifest;
  // Consent for a plugin already on this device replaces it: the dialog says it is an update.
  const installedVersion = request?.installedVersion;
  const update = installedVersion !== undefined;
  const permissions = manifest?.permissions ?? [];
  const settingsAccess = manifest?.settingsAccess;
  const networkOrigins = manifest?.networkAccess?.origins ?? [];
  const books = request?.books ?? [];
  // Plugins that cannot reach a book on their own are not asked: the grant
  // would have nothing to narrow, so they keep what they hold (all books for
  // a new install). A narrowed grant is still shown, so an update can neither
  // hide it nor widen it unseen.
  const currentGrant = request?.currentGrant;
  const asksBookAccess = pluginBookAccessApplies(permissions) || (currentGrant?.mode ?? "all") !== "all";
  // Validated before consent; a subdomain pattern spells out that its apex is excluded.
  const networkOriginLabel = (origin: string) => {
    const pattern = parsePluginOriginPattern(origin);
    if (pattern.kind === "any") return t("settings.networkAccess.all");
    return pattern.kind === "subdomains"
      ? t("settings.networkAccess.subdomains", { origin, domain: pattern.suffix })
      : origin;
  };
  const settingGrants = (["discover", "read", "write"] as const).flatMap((operation) =>
    (settingsAccess?.[operation] ?? []).map((path) => ({ operation, path })),
  );

  const valid = isValidPluginBookAccess(grant, books);

  const cancel = () => {
    if (!busy) request?.resolve(false);
  };

  const confirm = () => {
    if (!request || busy) return;
    if (!valid) {
      setInvalid(true);
      return;
    }
    setBusy(true);
    setInvalid(false);
    try {
      request.resolve(true, grant);
    } catch {
      // Consent resolvers normally only settle the waiting install promise;
      // preserve the gate if a host surface rejects synchronously.
      setBusy(false);
      setInvalid(true);
    }
  };

  return (
    <Dialog
      open={request !== null}
      onClose={cancel}
      title={
        manifest
          ? t(update ? "settings.installConfirm.updateTitle" : "settings.installConfirm.title", {
              name: pluginDisplayName(manifest),
            })
          : ""
      }
      className="w-full max-w-md"
      bounded
    >
      {manifest && (
        <ScrollArea className={cn("flex min-h-0 flex-1 flex-col gap-3", surfaceBleedClassName)}>
          <Caption className="text-fg-subtle">
            {update && installedVersion !== manifest.version ? `v${installedVersion} → ` : ""}v{manifest.version}
            {manifest.author ? ` · ${manifest.author}` : ""}
          </Caption>
          {pluginDisplayDescription(manifest) && (
            <p className="font-sans text-sm text-fg-muted">{pluginDisplayDescription(manifest)}</p>
          )}

          <p className="border-l-2 border-border pl-3 font-sans text-caption leading-5 text-fg-muted">
            {t("settings.trustWarning")}
          </p>

          <PluginBlockPlacesNotice blocks={manifest.blocks ?? []} />

          <div className="flex flex-col gap-1.5">
            {permissions.length === 0 && settingGrants.length === 0 ? (
              <Caption className="text-fg-subtle">{t("settings.noPermissions")}</Caption>
            ) : (
              <>
                {permissions.map((permission) => (
                  <div key={permission} className="flex items-baseline gap-2">
                    <Badge className="shrink-0 text-eyebrow">{t(permissionNameKey(permission) as never)}</Badge>
                    <span className="font-sans text-caption leading-5 text-fg-muted">
                      {t(permissionLabelKey(permission) as never)}
                    </span>
                  </div>
                ))}
                {settingGrants.map(({ operation, path }) => (
                  <div key={`${operation}:${path}`} className="flex items-baseline gap-2">
                    <Badge className="shrink-0 text-eyebrow">
                      {t(`settings.settingsAccess.${operation}` as never)}
                    </Badge>
                    <span className="font-mono text-caption leading-5 text-fg-muted">{path}</span>
                  </div>
                ))}
                {permissions.includes("service:network") && (
                  <div className="flex min-w-0 flex-col gap-1">
                    <Caption>{t("settings.networkAccess.title")}</Caption>
                    {networkOrigins.length === 0 ? (
                      <Caption className="text-fg-muted">{t("settings.networkAccess.none")}</Caption>
                    ) : (
                      networkOrigins.map((origin) => (
                        <Caption key={origin} className="wrap-anywhere text-fg-muted">
                          {networkOriginLabel(origin)}
                        </Caption>
                      ))
                    )}
                  </div>
                )}
              </>
            )}
          </div>

          {asksBookAccess && (
            <PluginBookAccessSelector
              value={grant}
              books={books}
              disabled={busy}
              onChange={(next) => {
                setGrant(next);
                setInvalid(false);
              }}
            />
          )}
          {invalid && <InlineError compact>{t("settings.bookAccess.invalidBook")}</InlineError>}
        </ScrollArea>
      )}
      {manifest && (
        <div className="mt-5 flex shrink-0 flex-wrap justify-end gap-2">
          <Button size="sm" variant="ghost" disabled={busy} onClick={cancel}>
            {t("settings.installConfirm.cancel")}
          </Button>
          <Button size="sm" disabled={busy || !valid} aria-busy={busy} onClick={confirm}>
            {update
              ? busy
                ? t("settings.installConfirm.updating")
                : t("settings.installConfirm.updateConfirm")
              : busy
                ? t("settings.installConfirm.installing")
                : t("settings.installConfirm.confirm")}
          </Button>
        </div>
      )}
    </Dialog>
  );
}
