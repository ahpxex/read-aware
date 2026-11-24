import { createElement, lazy, useState, type ComponentType } from "react";

/**
 * A surface split out of the boot chunk and fetched on idle (see
 * app-warmup.ts). `preload` fetches its module; a mount made once it has
 * arrived renders the component itself.
 *
 * React.lazy alone would not do: its own state starts empty whatever the
 * module cache holds, so the first render of every lazy surface suspended
 * even when warmup had long fetched the code, and React holds a boundary's
 * content back for up to 300 ms after showing its fallback. Each surface's
 * first appearance (Settings on Cmd+,, a book, Agent, Stats, Notes) came a
 * third of a second late. A mount made before the module arrived keeps the
 * lazy component, so nothing it holds remounts when the module lands.
 */
export function preloadable<P extends object>(name: string, load: () => Promise<ComponentType<P>>) {
  let loaded: ComponentType<P> | undefined;
  let pending: Promise<ComponentType<P>> | undefined;
  const preload = () =>
    (pending ??= load().then(
      (component) => (loaded = component),
      (error: unknown) => {
        // A failed fetch is retried by the next preload or render.
        pending = undefined;
        throw error;
      },
    ));
  const Lazy = lazy(() => preload().then((component) => ({ default: component })));
  function Surface(props: P) {
    const [Component] = useState<ComponentType<P>>(() => loaded ?? Lazy);
    return createElement(Component, props);
  }
  Surface.displayName = name;
  return { Surface, preload };
}

export const readerWorkspace = preloadable("ReaderWorkspace", () =>
  import("./features/reader/components/ReaderWorkspace").then((m) => m.ReaderWorkspace),
);
export const agentWorkspace = preloadable("AgentWorkspace", () =>
  import("./features/agent/components/AgentWorkspace").then((m) => m.AgentWorkspace),
);
export const statsWorkspace = preloadable("StatsWorkspace", () =>
  import("./features/stats/components/StatsWorkspace").then((m) => m.StatsWorkspace),
);
export const annotationsWorkspace = preloadable("AnnotationsWorkspace", () =>
  import("./features/annotations/components/AnnotationsWorkspace").then((m) => m.AnnotationsWorkspace),
);
export const settingsDialog = preloadable("SettingsDialog", () =>
  import("./features/settings/SettingsDialog").then((m) => m.SettingsDialog),
);
