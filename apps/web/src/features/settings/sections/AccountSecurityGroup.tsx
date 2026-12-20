/**
 * Container for the Account page's security group: the recovery kit of the
 * account this device syncs with, through the relay or a plugin transport.
 * Renders nothing while no account key is on this device (sync is off, or
 * the web shell, which has no sync) — there is nothing to secure or recover.
 * The rows are `AccountSecurityGroupView`.
 */
import { contributionText } from "../../../i18n/plugin-text";
import { useRecoveryKit } from "../hooks/useRecoveryKit";
import { useSyncAccountInfo } from "../hooks/useSyncAccountInfo";
import { useSyncConnection } from "../hooks/useSyncConnection";
import { AccountSecurityGroupView } from "./AccountSecurityGroupView";

export function AccountSecurityGroup() {
  const sync = useSyncConnection();
  const viaTransport = sync.connectedTransport;
  // The relay knows the account's email; offline it is left off the kit
  // rather than replaced by an opaque id.
  const accountInfo = useSyncAccountInfo(sync.connected && viaTransport === null);
  const transportEntry = viaTransport ? sync.transports.find((entry) => entry.ref === viaTransport.ref) : undefined;
  const accountLabel = viaTransport
    ? transportEntry
      ? `${contributionText(transportEntry.label)} · ${viaTransport.endpointId}`
      : viaTransport.endpointId
    : (accountInfo?.email ?? null);
  const kit = useRecoveryKit(accountLabel);

  if (!kit.available) return null;
  return (
    <AccountSecurityGroupView
      kept={kit.kept}
      saving={kit.saving}
      revealedKey={kit.revealed}
      onSave={() => void kit.save()}
      onCopy={() => void kit.copy()}
      onReveal={kit.reveal}
      onHide={kit.hide}
    />
  );
}
