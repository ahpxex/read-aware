import { syncFlowConditions } from "../../../services/sync-flow-conditions";
import { actorFromEvent, type DomainActor } from "../../../platform/domain-actor";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { useAtom } from "jotai";
import { AppError, type HostSyncFlow } from "@read-aware/core";
import { useToast } from "@read-aware/ui";
import { describeError, useTranslation } from "../../../i18n";
import { createLogger } from "../../../platform/logger";
import { getSyncConnectionBusy } from "../../../platform/sync/connection-operation";
import { getSyncStatusSnapshot } from "../../../platform/sync/sync-scheduler";
import { hostSyncFlows } from "../../../services/sync";
import { syncLoginTokenAtom } from "../../../state/ui";
import { usePlanPurchase } from "./usePlanPurchase";
import type { useSyncConnection } from "./useSyncConnection";

const log = createLogger("sync");

/** Settings owns all secrets, confirmations and user-facing failures. The
 * shared controller correlates only the action and its final outcome.
 *
 * This is the Account page's (relay) owner: sign-in, sign-out, account
 * deletion and billing. A plugin transport's connect/disconnect is owned by
 * `useTransportSyncFlows` on that plugin's settings page; the flow
 * controller navigates there (`syncFlowSection`), so a transport request
 * reaching this surface means that page is not mounted. */
export function useSyncAccountFlows(sync: ReturnType<typeof useSyncConnection>, purchaseAllowed: boolean) {
  const { t } = useTranslation("settings");
  const { toast } = useToast();
  const [connectOpen, setConnectOpen] = useState(false);
  const [disconnectOpen, setDisconnectOpen] = useState(false);
  const [deleteAccountOpen, setDeleteAccountOpen] = useState(false);
  const [accountWorking, setWorking] = useState(false);
  const purchase = usePlanPurchase(purchaseAllowed);
  const working = accountWorking || purchase.working;

  const close = () => {
    setConnectOpen(false);
    setDisconnectOpen(false);
    setDeleteAccountOpen(false);
  };
  const change = (action: HostSyncFlow, open: boolean, set: (open: boolean) => void) => {
    if (working || getSyncConnectionBusy()) return;
    if (!open) hostSyncFlows.dismiss(action);
    set(open);
  };
  const failure = (error: unknown) => {
    log.error("sync account action failed", error);
    toast({
      variant: "destructive",
      title: t("dataSync.noticeError"),
      description: describeError(error, { fallback: t("dataSync.connect.failed") }).body,
    });
  };
  const perform = async (
    action: HostSyncFlow,
    operation: (signal?: AbortSignal, origin?: DomainActor) => Promise<unknown>,
    origin?: DomainActor,
  ) => {
    setWorking(true);
    try {
      await hostSyncFlows.run(action, operation, false, origin);
      close();
    } catch (error) {
      failure(error);
    } finally {
      setWorking(false);
    }
  };
  const latest = useRef({ open: (_request: import("@read-aware/core").HostSyncFlowRequest) => {}, close });
  latest.current = {
    close,
    open: (request) => {
      if (working || getSyncConnectionBusy() || connectOpen || disconnectOpen || deleteAccountOpen)
        throw new AppError("ui/unavailable", "A native sync dialog is already active");
      const status = getSyncStatusSnapshot();
      const blocked = syncFlowConditions(
        request,
        status,
        getSyncConnectionBusy(),
        sync.transports,
        purchaseAllowed,
      ).find((value) => value.state === "unavailable");
      if (blocked)
        throw new AppError(
          blocked.errorCode === "sync/transport-unavailable" ? "sync/transport-unavailable" : "ui/unavailable",
          blocked.reason,
        );
      if (request.action === "connect") {
        if (request.transportRef)
          throw new AppError("ui/unavailable", "Transport connect is owned by the plugin's settings page");
        setConnectOpen(true);
      } else if (request.action === "disconnect") {
        // Disconnecting a transport belongs to its plugin page; only a binding
        // whose plugin is gone (no registered transport) is torn down here.
        if (
          status.backend === "transport" &&
          status.transportRef &&
          sync.transports.some((item) => item.ref === status.transportRef)
        )
          throw new AppError("ui/unavailable", "Transport disconnect is owned by the plugin's settings page");
        setDisconnectOpen(true);
      } else {
        // The hand-offs report their own failures (toast + log).
        if (request.action === "delete-account") setDeleteAccountOpen(true);
        else if (request.action === "billing") void purchase.openPortal(actorFromEvent(request));
        // A request names no plan, so it opens the full comparison.
        else void purchase.openPricing(actorFromEvent(request));
      }
    },
  };
  useLayoutEffect(
    () => hostSyncFlows.bind({ open: (request) => latest.current.open(request), close: () => latest.current.close() }),
    [],
  );

  // A deep-linked sign-in token opens the connect dialog, which consumes the
  // atom itself. Already connected — with a session the relay still honors —
  // the link has nothing left to do; a rejected session is exactly what the
  // link re-establishes, so it opens the dialog like a first sign-in.
  const [linkToken, setLinkToken] = useAtom(syncLoginTokenAtom);
  const { connected } = sync;
  const sessionRejected = sync.status.state === "unauthenticated";
  const openForLink = useEffectEvent(() => change("connect", true, setConnectOpen));
  useEffect(() => {
    if (!linkToken) return;
    if (connected && !sessionRejected) {
      setLinkToken(null);
      return;
    }
    // Opening waits while an account action runs; the dependency on `busy`
    // and `working` retries once it settles.
    openForLink();
  }, [linkToken, connected, sessionRejected, setLinkToken, sync.busy, working]);

  return {
    connectOpen,
    setConnectOpen: (open: boolean) => change("connect", open, setConnectOpen),
    disconnectOpen,
    setDisconnectOpen: (open: boolean) => change("disconnect", open, setDisconnectOpen),
    deleteAccountOpen,
    setDeleteAccountOpen: (open: boolean) => change("delete-account", open, setDeleteAccountOpen),
    working,
    disconnect: () => perform("disconnect", (_signal, origin) => sync.disconnect(origin)),
    deleteAccount: () =>
      perform("delete-account", async (_signal, origin) => {
        await sync.deleteAccount(origin);
        toast({ title: t("dataSync.noticeDone"), description: t("dataSync.deleteAccount.done") });
      }),
    purchase,
    sync: {
      ...sync,
      finishConnect: (...args: Parameters<typeof sync.finishConnect>) =>
        hostSyncFlows.run("connect", (_signal, origin) => sync.finishConnect(args[0], args[1], origin), true),
    },
  };
}
