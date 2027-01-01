import { useLayoutEffect, useRef, useState } from "react";
import { describeError, useTranslation } from "@/i18n";
import { createLogger } from "@/platform/logger";
import type { AIConfig } from "@/features/ai/lib/ai-config";
import { nativeConnectionTest } from "../lib/test-ai-connection";

const log = createLogger("ai-connection-test");

export function useAIConnectionTest(config: AIConfig, canTest: boolean, beforeTest: () => void) {
  const { t } = useTranslation("settings");
  const [isTesting, setIsTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ success: boolean; message: string } | null>(null);
  const active = useRef(false),
    epoch = useRef(0),
    mounted = useRef(false);
  const latest = useRef({ config, canTest, beforeTest });
  latest.current = { config, canTest, beforeTest };
  const resetTest = () => {
    epoch.current++;
    setTestResult(null);
  };
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      // oxlint-disable-next-line react-hooks/exhaustive-deps -- epoch is a generation counter, not a node: cleanup bumps the live value
      epoch.current++;
    };
  }, []);

  const handleTest = async () => {
    if (active.current || !latest.current.canTest) return;
    active.current = true;
    setIsTesting(true);
    setTestResult(null);
    const generation = epoch.current;
    try {
      const accepted = structuredClone(latest.current.config);
      latest.current.beforeTest();
      const response = await nativeConnectionTest.run(accepted);
      // An answer for a configuration the form no longer shows says nothing about the one it does.
      if (mounted.current && epoch.current === generation)
        setTestResult(
          response
            ? { success: true, message: t("aiConfig.testSuccessMessage", { response }) }
            : { success: false, message: t("aiConfig.testEmptyMessage") },
        );
    } catch (error) {
      log.error("AI connection test failed", error);
      if (mounted.current && epoch.current === generation)
        setTestResult({
          success: false,
          message: describeError(error, { fallback: t("aiConfig.testUnknownError") }).body,
        });
    } finally {
      active.current = false;
      if (mounted.current) setIsTesting(false);
    }
  };
  return { isTesting, testResult, handleTest, resetTest };
}
