import { useEffect } from "react";
import { setStatusBarHidden, setSystemBarSurface } from "@/platform/status-bar";
import { setTrafficLightsVisible } from "@/platform/traffic-lights";

/**
 * Sync the platform's window chrome with the reader's overlay header: while
 * `visible` is false (immersive reading) the macOS traffic lights and the
 * Android status bar hide; both return with the header and are always
 * restored on unmount so the rest of the app keeps its chrome. The system bars
 * left on screen then lie over the page (`darkPage`: its paper is dark), whose
 * colours are the reading theme's, not the app's.
 *
 * Restoration lives in its own mount-scoped effect rather than the sync effect's
 * cleanup, so toggling `visible` does not flash the chrome on/off.
 */
export function useImmersiveWindowControls(visible: boolean, darkPage: boolean): void {
  useEffect(() => {
    void setTrafficLightsVisible(visible);
    void setStatusBarHidden(!visible);
  }, [visible]);

  useEffect(() => {
    void setSystemBarSurface({ page: visible ? null : darkPage });
  }, [visible, darkPage]);

  useEffect(() => {
    return () => {
      void setSystemBarSurface({ page: null });
      void setTrafficLightsVisible(true);
      void setStatusBarHidden(false);
    };
  }, []);
}
