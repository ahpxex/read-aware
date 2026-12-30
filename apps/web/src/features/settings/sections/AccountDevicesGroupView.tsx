/**
 * The account's devices, as pure presentation: one row per signed-in device
 * — its name (or, unnamed, its platform), a device icon, "This device" or
 * when it was last active, and, for every other device, a Sign out control
 * behind a confirmation. This device signs out from the account's own row on
 * the Account page, so its row here has no second control for that.
 *
 * Split from `AccountDevicesGroup` (which reads the relay and runs the
 * sign-out) so every state — several devices, loading, a failed read, the
 * confirmation — renders in Storybook.
 */
import { Devices, DeviceMobile, DeviceTablet, Globe, Laptop, type Icon } from "@phosphor-icons/react";
import type { AccountDevice } from "@read-aware/core";
import { Button, Dialog, InlineError, SettingsRow, Spinner } from "@read-aware/ui";
import { formatRelativeTime, useTranslation } from "@/i18n";
import { SettingsGroup } from "../components/SettingsGroup";
import { deviceKind, type DeviceKind } from "../lib/account-devices";

export type AccountDevicesView =
  | { status: "loading" }
  | { status: "ready"; devices: AccountDevice[] }
  /** `message` is already localized; `retryable` per describeError. */
  | { status: "failed"; message: string; retryable: boolean };

type AccountDevicesGroupViewProps = {
  devices: AccountDevicesView;
  /** The clock "last active" is measured against (fixed in stories). */
  now: number;
  onRetry: () => void;
  /** The other device whose sign-out is awaiting confirmation, if any. */
  confirming: AccountDevice | null;
  /** A sign-out is running; the confirmation is locked meanwhile. */
  signingOut: boolean;
  onRequestSignOut: (device: AccountDevice) => void;
  onCancelSignOut: () => void;
  onConfirmSignOut: () => void;
};

const KIND_ICONS: Record<DeviceKind, Icon> = {
  computer: Laptop,
  phone: DeviceMobile,
  tablet: DeviceTablet,
  browser: Globe,
  unknown: Devices,
};

export function AccountDevicesGroupView({
  devices,
  now,
  onRetry,
  confirming,
  signingOut,
  onRequestSignOut,
  onCancelSignOut,
  onConfirmSignOut,
}: AccountDevicesGroupViewProps) {
  const { t } = useTranslation(["settings", "common"]);
  const nameOf = (device: AccountDevice) =>
    device.name ?? t(`settings:accountDevices.unnamed.${device.platform ?? "unknown"}`);

  return (
    <SettingsGroup title={t("settings:accountDevices.title")} description={t("settings:accountDevices.description")}>
      {devices.status === "loading" && (
        <SettingsRow title={t("settings:accountDevices.loading")} control={<Spinner size="sm" />} />
      )}
      {devices.status === "failed" && (
        <InlineError
          compact
          onRetry={devices.retryable ? onRetry : undefined}
          retryLabel={t("common:errorBoundary.retry")}
        >
          {devices.message}
        </InlineError>
      )}
      {devices.status === "ready" && (
        <ul aria-label={t("settings:accountDevices.listLabel")}>
          {devices.devices.map((device) => {
            const KindIcon = KIND_ICONS[deviceKind(device)];
            const name = nameOf(device);
            const activity = device.current
              ? t("settings:accountDevices.thisDevice")
              : t("settings:accountDevices.lastActive", {
                  time: formatRelativeTime(Date.parse(device.lastSeenAt), now),
                });
            return (
              <li key={device.id} aria-label={name} className="py-3 first:pt-0 last:pb-0">
                <SettingsRow
                  title={
                    <span className="flex min-w-0 items-center gap-2">
                      <KindIcon size={16} aria-hidden className="shrink-0 text-fg-muted" />
                      <span className="truncate">{name}</span>
                    </span>
                  }
                  description={
                    // Under the name, past the icon.
                    <span className="block pl-6">
                      {device.platform
                        ? `${t(`settings:accountDevices.platform.${device.platform}`)} · ${activity}`
                        : activity}
                    </span>
                  }
                  control={
                    device.current ? undefined : (
                      <Button
                        size="sm"
                        variant="ghost"
                        className="-mr-4"
                        aria-label={t("settings:accountDevices.signOutNamed", { name })}
                        onClick={() => onRequestSignOut(device)}
                      >
                        {t("settings:accountDevices.signOut")}
                      </Button>
                    )
                  }
                />
              </li>
            );
          })}
        </ul>
      )}
      <Dialog
        open={confirming !== null}
        onClose={() => {
          if (!signingOut) onCancelSignOut();
        }}
        title={t("settings:accountDevices.signOutTitle", { name: confirming ? nameOf(confirming) : "" })}
      >
        <div className="space-y-4">
          <p>{t("settings:accountDevices.signOutBody", { name: confirming ? nameOf(confirming) : "" })}</p>
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="ghost" size="sm" disabled={signingOut} onClick={onCancelSignOut}>
              {t("settings:accountDevices.cancel")}
            </Button>
            <Button variant="danger" size="sm" disabled={signingOut} onClick={onConfirmSignOut}>
              {signingOut ? t("settings:accountDevices.signingOut") : t("settings:accountDevices.signOut")}
            </Button>
          </div>
        </div>
      </Dialog>
    </SettingsGroup>
  );
}
