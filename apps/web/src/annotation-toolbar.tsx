import { Agentation } from "agentation";
import { createRoot, type Root } from "react-dom/client";

let mounted: { root: Root; host: HTMLElement } | undefined;

/**
 * Agentation's toolbar over the page, for development only: point at anything
 * in the interface, write what should change, and Copy gives an agent every
 * note with its component and source line. The app (main.tsx) and Storybook
 * (.storybook/preview.ts) import it only from a dev server, so no build contains
 * it. It has a root of its own, outside the app's tree and providers.
 *
 * `page` names what is on screen where the path does not (a story). Notes are
 * kept per page, in this origin's localStorage.
 */
export function showAnnotationToolbar(page?: string): void {
  if (page) history.replaceState(history.state, "", `#${page}`);
  if (!mounted) {
    const host = document.createElement("div");
    document.body.append(host);
    mounted = { root: createRoot(document.createElement("div")), host };
  }
  mounted.root.render(
    <Agentation
      // replaceState announces no hash change, so another page is another toolbar.
      key={page}
      appName="ReadAware"
      useHashLocation={page !== undefined}
      // With a container it hears Escape before the page does: Escape ends the
      // note or the annotating, and leaves the dialog being annotated open.
      portalContainer={mounted.host}
    />,
  );
}
