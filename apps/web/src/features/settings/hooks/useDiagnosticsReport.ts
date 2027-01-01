import { causalActor } from "@/platform/domain-actor";
import { useLayoutEffect, useRef, useState } from "react";
import type { DiagnosticsReportAction } from "@read-aware/core";
import { useToast } from "@read-aware/ui";
import { describeError, useTranslation } from "@/i18n";
import { createLogger } from "@/platform/logger";
import {
  assembleDiagnosticsBundle,
  exportDiagnosticsBundle,
  sendDiagnosticsReport,
  type DiagnosticsBundle,
} from "../lib/diagnostics";

type Report =
  | { action: DiagnosticsReportAction; step: "assembling" }
  | { action: DiagnosticsReportAction; step: "preview" | "working"; bundle: DiagnosticsBundle }
  | { action: "send"; step: "sent"; reportId: string };
const log = createLogger("diagnostics");

/** What is sent or saved is what the preview shows. */
export function useDiagnosticsReport() {
  const { t } = useTranslation("settings");
  const { toast } = useToast();
  const [report, setReport] = useState<Report | null>(null);
  const current = useRef<Report | null>(null),
    generation = useRef(0);
  const publish = (value: Report | null) => {
    current.current = value;
    setReport(value);
  };
  const reset = () => {
    generation.current++;
    publish(null);
  };
  const failure = (error: unknown, action: DiagnosticsReportAction) => {
    log.error(`diagnostics ${action} failed`, error);
    toast({
      variant: "destructive",
      title: t(action === "export" ? "about.diagnostics.exportError" : "about.diagnostics.reportError"),
      description: action === "export" ? describeError(error).body : t("about.diagnostics.reportErrorHint"),
    });
  };
  useLayoutEffect(
    () => () => {
      generation.current++;
    },
    [],
  );

  const open = async (action: DiagnosticsReportAction) => {
    if (current.current) return;
    const ticket = ++generation.current;
    publish({ action, step: "assembling" });
    try {
      const bundle = await assembleDiagnosticsBundle(causalActor("user"));
      if (ticket === generation.current) publish({ action, step: "preview", bundle });
    } catch (error) {
      if (ticket !== generation.current) {
        log.warn("Abandoned diagnostics assembly failed", error);
        return;
      }
      reset();
      failure(error, action);
    }
  };
  const close = () => {
    if (!current.current || current.current.step === "working") return;
    reset();
  };
  const confirm = async () => {
    const value = current.current;
    if (!value || value.step !== "preview") return;
    const ticket = generation.current;
    publish({ ...value, step: "working" });
    try {
      if (value.action === "send") {
        const reportId = await sendDiagnosticsReport(value.bundle);
        if (ticket === generation.current) publish({ action: "send", step: "sent", reportId });
        return;
      }
      const saved = await exportDiagnosticsBundle(value.bundle);
      if (ticket !== generation.current) return;
      reset();
      if (saved)
        toast({
          variant: "success",
          title: t("about.diagnostics.noticeDone"),
          description: t("about.diagnostics.exportSuccess"),
        });
    } catch (error) {
      if (ticket !== generation.current) {
        log.warn("Abandoned diagnostic action failed", error);
        return;
      }
      publish({ ...value, step: "preview" });
      failure(error, value.action);
    }
  };
  return { report, close, confirm, open: (action: DiagnosticsReportAction) => void open(action) };
}
