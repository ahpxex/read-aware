/**
 * What a plugin's drawing talks to the app with. Its page loads it first:
 *   <link rel="stylesheet" href="/__readaware/drawing.css">
 *   <script src="/__readaware/drawing.js"></script>
 * It tells the app that the page is there and how tall it is, and gives the
 * page `readaware`: the data its plugin handed it, and the way to answer.
 *
 * A drawing is a picture, and everything around it is the app's. One that puts
 * up a button or a field of its own is not shown.
 */
(() => {
  const host = window.parent;
  const post = (message) => host.postMessage({ readaware: 1, ...message }, "*");
  const listeners = new Set();
  let arrive;
  const ready = new Promise((resolve) => {
    arrive = resolve;
  });

  const readaware = {
    /** What the plugin handed over (`data` of its view), as it is now. */
    data: undefined,
    /** The app's language, as a BCP 47 tag. */
    locale: "en",
    /** The app is dark now. */
    dark: false,
    /** The reader asked for less movement, or reads on e-ink. */
    reducedMotion: false,
    /** Settles once the first data is here. */
    ready,
    /** Called with the data now, and whenever it or the app's look changes. Returns the way to stop. */
    onChange(listener) {
      listeners.add(listener);
      if (readaware.data !== undefined) listener(readaware.data);
      return () => listeners.delete(listener);
    },
    /** Sends a message to the plugin (`onMessage` of its view). Plain data only. */
    send(message) {
      post({ type: "message", message });
    },
  };
  Object.defineProperty(window, "readaware", { value: readaware, enumerable: true });

  const wear = (look) => {
    const root = document.documentElement;
    for (const [name, value] of Object.entries(look.tokens)) root.style.setProperty(name, value);
    root.style.colorScheme = look.dark ? "dark" : "light";
    root.dataset.theme = look.dark ? "dark" : "light";
    root.lang = look.locale;
    readaware.locale = look.locale;
    readaware.dark = look.dark;
    readaware.reducedMotion = look.reducedMotion;
    if (look.fonts && !document.getElementById("readaware-fonts")) {
      const fonts = document.createElement("style");
      fonts.id = "readaware-fonts";
      fonts.textContent = look.fonts;
      document.head.append(fonts);
    }
  };

  window.addEventListener("message", (event) => {
    if (event.source !== host || event.data?.readaware !== 1) return;
    const { type, look, data, fits } = event.data;
    if (type !== "state") return;
    if (typeof fits === "boolean") document.documentElement.style.overflow = fits ? "hidden" : "";
    if (look) wear(look);
    if ("data" in event.data) readaware.data = data;
    if (!look && !("data" in event.data)) return;
    arrive(readaware.data);
    for (const listener of listeners) listener(readaware.data);
  });

  // The app's keys work from here too: closing with Escape, and its shortcuts.
  window.addEventListener("keydown", (event) => {
    if (event.defaultPrevented || event.isComposing) return;
    if (event.key !== "Escape" && !event.metaKey && !event.ctrlKey) return;
    const { key, code, metaKey, ctrlKey, altKey, shiftKey } = event;
    post({ type: "key", key: { key, code, metaKey, ctrlKey, altKey, shiftKey } });
  });
  // A web address opens in the reader's browser; the page itself stays.
  document.addEventListener("click", (event) => {
    const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
    if (!link || event.defaultPrevented || !/^https?:/i.test(link.getAttribute("href"))) return;
    event.preventDefault();
    post({ type: "link", url: link.href });
  });

  const CONTROLS = "button, input, select, textarea, [contenteditable]:not([contenteditable='false' i])";
  /** Says so once, with the element's name, when the page holds a control. */
  const watchControls = () => {
    const look = () => {
      const control = document.querySelector(CONTROLS);
      if (!control) return false;
      watch.disconnect();
      post({ type: "control", name: control.localName });
      return true;
    };
    const watch = new MutationObserver(look);
    if (!look()) {
      const parts = { childList: true, subtree: true, attributes: true, attributeFilter: ["contenteditable"] };
      watch.observe(document.documentElement, parts);
    }
  };

  const start = () => {
    const measure = () => {
      const style = getComputedStyle(document.body);
      const margins = Number.parseFloat(style.marginTop) + Number.parseFloat(style.marginBottom);
      post({ type: "size", height: Math.ceil(document.body.getBoundingClientRect().height + margins) });
    };
    new ResizeObserver(measure).observe(document.body);
    post({ type: "ready" });
    watchControls();
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start, { once: true });
  else start();
})();
