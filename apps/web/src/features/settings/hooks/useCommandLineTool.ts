import { useCallback, useEffect, useRef, useState } from "react";
import { useToast } from "@read-aware/ui";
import { describeError } from "@/i18n/describe-error";
import { commandLineTool, type CommandLineToolStatus } from "@/platform/command-line-tool";
import { createLogger } from "@/platform/logger";

type State =
  { status: "loading" } | { status: "ready"; tool: CommandLineToolStatus } | { status: "failed"; error: unknown };

const log = createLogger("command-line-tool");

export function useCommandLineTool() {
  const { toast } = useToast();
  const supported = commandLineTool.supported();
  const [state, setState] = useState<State>({ status: "loading" });
  const [busy, setBusy] = useState(false);
  const mounted = useRef(false);

  const refresh = useCallback(async () => {
    try {
      const tool = await commandLineTool.read();
      if (mounted.current) setState({ status: "ready", tool });
    } catch (error) {
      log.error("Reading the command-line tool's status failed", error);
      if (mounted.current) setState({ status: "failed", error });
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    if (supported) void refresh();
    return () => {
      mounted.current = false;
    };
  }, [refresh, supported]);

  const change = async (work: Promise<CommandLineToolStatus>) => {
    setBusy(true);
    try {
      const tool = await work;
      if (mounted.current) setState({ status: "ready", tool });
    } catch (error) {
      log.error("Changing the command-line tool failed", error);
      if (mounted.current) toast({ variant: "destructive", description: describeError(error).body });
    } finally {
      if (mounted.current) setBusy(false);
    }
  };

  return {
    supported,
    state,
    busy,
    refresh,
    install: (prompt: string) => change(commandLineTool.install(prompt)),
    remove: (prompt: string) => change(commandLineTool.remove(prompt)),
  };
}
