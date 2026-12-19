/**
 * Book sections the app assembles itself (plugin-served virtual books, plain
 * text, single-file HTML) load in foliate's iframe, which is sandboxed with
 * `allow-scripts allow-same-origin`: the section document's own CSP is all
 * that stops book script (f5d05cd3). The regex sanitizer strips the obvious
 * forms first, so the section here also carries forms it misses, and the
 * suite checks they reach the document yet never run. A control section
 * without the CSP meta proves the suite would see them run.
 */
import type { Book } from "../../foliate-js/src/book";
import type { View } from "../../foliate-js/src/view";
import { wrapSectionHtml } from "../../src/features/reader/lib/section-document";
import { buildVirtualFoliateBook } from "../../src/features/reader/lib/virtual-book";

type Result = { name: string; passed: boolean; details?: string };

const SECTION = `<p>Book text.</p>
<script>document.documentElement.dataset.ranScript = "plain"</script>
<img id="plain" src="data:," onerror="document.documentElement.dataset.ranHandler = 'plain'">
<script id="unstripped">document.documentElement.dataset.ranScript = "unstripped"</script x>
<img id="unstripped-handler" src="data:," /onerror="document.documentElement.dataset.ranHandler = 'unstripped'">`;

const CSP_META = /<meta http-equiv="Content-Security-Policy"[^>]*>/;

type Outcome = { ranScript?: string; ranHandler?: string; script: boolean; handler: boolean };

async function loadSection(ViewClass: typeof View, book: Book): Promise<Outcome> {
  const view = new ViewClass();
  view.style.cssText =
    "display:block;position:fixed;left:0;top:0;width:800px;height:600px;opacity:0;pointer-events:none;z-index:-1";
  document.body.append(view);
  try {
    await view.open(book);
    await view.goTo(0);
    const renderer = view.renderer;
    if (!renderer || !("getContents" in renderer)) throw new Error("Missing paginator");
    const doc = renderer.getContents()[0]!.doc;
    const image = doc.getElementById("unstripped-handler") as HTMLImageElement | null;
    // The broken images fire `error` once they have been tried; give any
    // handler that is allowed to run the chance to.
    if (image && !image.complete) await new Promise((resolve) => image.addEventListener("error", resolve));
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    await new Promise((resolve) => setTimeout(resolve, 100));
    const { ranScript, ranHandler } = doc.documentElement.dataset;
    return {
      ranScript,
      ranHandler,
      script: doc.getElementById("unstripped")?.localName === "script",
      handler: image?.hasAttribute("onerror") ?? false,
    };
  } finally {
    await view.close();
    view.remove();
  }
}

export async function runSectionCspRegressions(ViewClass: typeof View): Promise<Result[]> {
  if (!("__TAURI_INTERNALS__" in window)) throw new Error("Run inside foreground Tauri");
  const results: Result[] = [];
  const record = async (name: string, run: () => Promise<void>) => {
    try {
      await run();
      results.push({ name, passed: true });
    } catch (error) {
      results.push({ name, passed: false, details: error instanceof Error ? error.message : String(error) });
    }
  };
  const book = await buildVirtualFoliateBook({
    title: "Scripted",
    language: "en",
    sections: [{ id: "scripted", title: "Scripted", html: SECTION }],
  });

  await record("a section without its CSP runs the payloads (control)", async () => {
    // The document the virtual book loads, less its CSP meta.
    const markup = wrapSectionHtml(SECTION, "Scripted", "en");
    if (!CSP_META.test(markup)) throw new Error("The section document carries no CSP meta to remove");
    const url = URL.createObjectURL(new Blob([markup.replace(CSP_META, "")], { type: "text/html" }));
    try {
      const outcome = await loadSection(ViewClass, {
        ...book,
        sections: [{ ...book.sections[0]!, load: () => url, unload: () => {} }],
      });
      if (outcome.ranScript !== "unstripped" || outcome.ranHandler !== "unstripped")
        throw new Error(`The unprotected payloads did not run: ${JSON.stringify(outcome)}`);
    } finally {
      URL.revokeObjectURL(url);
    }
  });

  await record("a virtual book section runs neither script nor event handlers", async () => {
    const outcome = await loadSection(ViewClass, book);
    if (!outcome.script || !outcome.handler)
      throw new Error(`The sanitizer removed the payloads, so the CSP went untested: ${JSON.stringify(outcome)}`);
    if (outcome.ranScript || outcome.ranHandler) throw new Error(`Book script ran: ${JSON.stringify(outcome)}`);
  });
  return results;
}
