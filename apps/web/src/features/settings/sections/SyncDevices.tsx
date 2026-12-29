/**
 * The account's other devices from the reader's side: what they find on each
 * when they pick it up. Managing them (names, signing one out) is the Account
 * page's.
 */
import type { AccountDevice } from "@read-aware/core";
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
  if (devices.length === 0)
    return <p className="mt-7 font-sans text-label text-fg-muted">{t("dataSync.overview.devices.alone")}</p>;
  return (
    <ul aria-label={t("dataSync.overview.devices.label")} className="mt-7 space-y-5">
      {devices.map((device) => (
        <li key={device.id}>
          <p className="flex flex-wrap items-baseline gap-x-3">
            <span className="min-w-0 font-serif text-base text-fg [overflow-wrap:anywhere]">
              {device.name ?? t(`accountDevices.unnamed.${device.platform ?? "unknown"}`)}
            </span>
            <span className="font-sans text-caption text-fg-subtle tabular-nums">
              {t("accountDevices.lastActive", { time: formatRelativeTime(Date.parse(device.lastSeenAt), now) })}
            </span>
          </p>
          <p className="mt-0.5 font-sans text-label text-fg-muted tabular-nums">
            {deviceStandingText(t, standingOf(device), now)}
          </p>
        </li>
      ))}
    </ul>
  );
}
