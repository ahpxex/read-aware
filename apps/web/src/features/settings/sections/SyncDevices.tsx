/**
 * The account's other devices from the reader's side: what they find on each
 * when they pick it up. Managing them (names, signing one out) is the Account
 * page's.
 */
import type { AccountDevice } from "@read-aware/core";
import { SettingsGroup, SettingsRow } from "@read-aware/ui";
import { formatRelativeTime, useTranslation } from "@/i18n";
import type { DeviceStanding } from "../lib/sync-devices";
import { deviceStandingText } from "../lib/sync-overview-text";

type SyncDevicesProps = {
  devices: readonly AccountDevice[];
  standingOf: (device: AccountDevice) => DeviceStanding;
  now: number;
};

export function SyncDevices({ devices, standingOf, now }: SyncDevicesProps) {
  const { t } = useTranslation("settings");
  return (
    <SettingsGroup className="mt-6.5" title={t("accountDevices.title")}>
      {devices.length === 0 ? (
        <SettingsRow
          title={t("dataSync.overview.devices.alone")}
          description={t("dataSync.overview.devices.aloneMeans")}
        />
      ) : (
        <ul aria-label={t("dataSync.overview.devices.label")}>
          {devices.map((device) => (
            <li key={device.id}>
              <SettingsRow
                title={device.name ?? t(`accountDevices.unnamed.${device.platform ?? "unknown"}`)}
                description={deviceStandingText(t, standingOf(device), now)}
                control={
                  <span className="font-sans text-caption text-fg-subtle tabular-nums">
                    {t("accountDevices.lastActive", { time: formatRelativeTime(Date.parse(device.lastSeenAt), now) })}
                  </span>
                }
              />
            </li>
          ))}
        </ul>
      )}
    </SettingsGroup>
  );
}
