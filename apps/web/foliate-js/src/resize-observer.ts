const size = (element: HTMLElement, spacers: HTMLElement[]) =>
  [element.clientWidth, element.clientHeight, ...spacers.map((spacer) => spacer.offsetHeight)].join(" ");

/** Lays the content out again as soon as its box changes size, in the
 * observer callback itself: a window drag reflows in the same frame. The
 * render keeps the context the content had (its last positioning cause). */
export class RendererResizeObserver {
  #observer: ResizeObserver;
  #element: HTMLElement | undefined;
  #spacers: HTMLElement[] = [];
  #size: string | undefined;
  constructor(context: () => object | undefined, render: (context?: object) => void) {
    this.#observer = new ResizeObserver(() => {
      const element = this.#element,
        before = this.#size;
      if (!element || !before) return;
      const next = size(element, this.#spacers);
      if (next === before) return;
      this.#size = next;
      render(context());
    });
  }
  /** `spacers` stand inside `element` and take their height off the room it
   * has for content: one changing size lays out again like the box itself. */
  observe(element: HTMLElement, spacers: HTMLElement[] = []) {
    this.disconnect();
    this.#element = element;
    this.#spacers = spacers;
    this.#size = size(element, spacers);
    for (const observed of [element, ...spacers]) this.#observer.observe(observed);
  }
  disconnect() {
    this.#element = undefined;
    this.#spacers = [];
    this.#size = undefined;
    this.#observer.disconnect();
  }
}
