/**
 * The App Store's plans as a container, mounted once in App and opened through
 * `appStorePlansAtom` by whichever surface offered a plan. The dialog itself
 * is `AppStorePlansView`.
 */
import { useAtom } from "jotai";
import { Dialog } from "@read-aware/ui";
import { useTranslation } from "@/i18n";
import { appStorePlansAtom } from "@/state/ui";
import { useAppStorePlans } from "../hooks/useAppStorePlans";
import { useSyncAccountInfo } from "../hooks/useSyncAccountInfo";
import { AppStorePlansView } from "./AppStorePlansView";

export function AppStorePlansDialog() {
  const { t } = useTranslation("settings");
  const [request, setRequest] = useAtom(appStorePlansAtom);
  const open = request !== null;
  const account = useSyncAccountInfo(open);
  const plans = useAppStorePlans(open);
  const close = () => {
    // The App Store's sheet is up; its answer still has to be delivered.
    if (!plans.work) setRequest(null);
  };
  return (
    <Dialog open={open} onClose={close} title={t("appStorePlans.title")} bounded>
      <AppStorePlansView
        prices={plans.prices}
        current={account?.tier ?? null}
        subscribed={account?.planSource === "app-store"}
        suggested={request?.plan ?? null}
        work={plans.work}
        onRetry={plans.reload}
        onPurchase={(plan) => {
          void plans.purchase(plan).then((bought) => {
            if (bought) setRequest(null);
          });
        }}
        onRestore={() => void plans.restore()}
        onManage={() => void plans.manage()}
      />
    </Dialog>
  );
}
