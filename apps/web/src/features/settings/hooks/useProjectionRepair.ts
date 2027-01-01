import { useLayoutEffect, useSyncExternalStore } from "react";
import { projectionRepair } from "@/services/diagnostics";

export function useProjectionRepair() {
  const state = useSyncExternalStore(projectionRepair.subscribe, projectionRepair.snapshot);
  useLayoutEffect(() => projectionRepair.close, []);
  return {
    state,
    close: projectionRepair.close,
    confirm: projectionRepair.confirm,
    open: () => void projectionRepair.open(),
  };
}
