import { useCallback, useRef } from "react";
import { useToast } from "@read-aware/ui";
import { describeError, useTranslation } from "@/i18n";
import { createLogger } from "@/platform/logger";
import type { SystemTextFailureKey } from "../lib/system-text-handlers";

const log = createLogger("system-text");

/** How a system text service that failed says so. Stable: handlers outlive the render they were made in. */
export function useSystemTextFailure(): (key: SystemTextFailureKey, error: unknown, app?: string) => void {
  const { toast } = useToast();
  const { t } = useTranslation("reader");
  const failRef = useRef<(key: SystemTextFailureKey, error: unknown, app?: string) => void>(() => {});
  failRef.current = (key, error, app) => {
    log.error(`system text service failed (${key})`, error);
    toast({ variant: "destructive", title: t(key, { app: app ?? "" }), description: describeError(error).body });
  };
  return useCallback((key, error, app) => failRef.current(key, error, app), []);
}
