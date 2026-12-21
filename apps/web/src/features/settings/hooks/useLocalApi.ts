import { useCallback, useEffect, useRef, useState } from "react";
import { useToast } from "@read-aware/ui";
import { describeError, describeErrorCode, useTranslation, type ErrorDescription } from "@/i18n";
import {
  readLocalApiStatus,
  setLocalApiEnabled,
  readLocalApiToken,
  rotateLocalApiToken,
  supportsLocalApi,
  type LocalApiStatus,
} from "@/platform/local-api";
import { createLogger } from "@/platform/logger";
import { hostIO } from "@/services/host-io";

const SKILL_SOURCE_URL = "https://raw.githubusercontent.com/ahpxex/read-aware/main/skills/readaware/SKILL.md";
const SKILL_PAGE_URL = "https://github.com/ahpxex/read-aware/blob/main/skills/readaware/SKILL.md";

const log = createLogger("local-api-settings");
export function useLocalApi() {
  const { t } = useTranslation("settings");
  const { toast } = useToast();
  const supported = supportsLocalApi();
  const [status, setStatus] = useState<LocalApiStatus | null>(null);
  /** Why the status is unknown or the server is not serving, in the app's words. */
  const [failure, setFailure] = useState<ErrorDescription | null>(null);
  const [busy, setBusy] = useState(false);
  const active = useRef(false);
  const mounted = useRef(false);
  const accept = useCallback((next: LocalApiStatus) => {
    if (!mounted.current) return;
    setStatus(next);
    setFailure(next.errorCode ? describeErrorCode(next.errorCode) : null);
  }, []);
  const refresh = useCallback(async () => {
    try {
      accept(await readLocalApiStatus());
    } catch (error) {
      log.error("Status read failed", error);
      if (mounted.current) setFailure(describeError(error));
    }
  }, [accept]);
  useEffect(() => {
    mounted.current = true;
    if (supported) void refresh();
    return () => {
      mounted.current = false;
    };
  }, [refresh, supported]);
  const run = async (work: () => Promise<void>) => {
    if (active.current) return;
    active.current = true;
    setBusy(true);
    try {
      await work();
    } catch (error) {
      log.error("Action failed", error);
      if (mounted.current) toast({ variant: "destructive", description: describeError(error).body });
      await refresh();
    } finally {
      active.current = false;
      if (mounted.current) setBusy(false);
    }
  };
  return {
    supported,
    status,
    failure,
    busy,
    refresh,
    change: (enabled: boolean) =>
      run(async () => {
        accept(await setLocalApiEnabled(enabled));
      }),
    retry: () =>
      run(async () => {
        accept(await setLocalApiEnabled(true));
      }),
    rotate: () =>
      run(async () => {
        accept(await rotateLocalApiToken());
        toast({ description: t("localApi.rotated") });
      }),
    copyConnection: () =>
      run(async () => {
        const token = await readLocalApiToken();
        await hostIO.writeClipboard(
          `export READAWARE_API_URL='${status!.baseUrl}'\nexport READAWARE_API_TOKEN='${token}'`,
        );
        toast({ description: t("localApi.copied") });
      }),
    openSkill: () => run(() => hostIO.openExternal(SKILL_PAGE_URL)),
    copyInstallPrompt: () =>
      run(async () => {
        await hostIO.writeClipboard(t("localApi.installPrompt", { url: SKILL_SOURCE_URL }));
        toast({ description: t("localApi.installPromptCopied") });
      }),
  };
}
