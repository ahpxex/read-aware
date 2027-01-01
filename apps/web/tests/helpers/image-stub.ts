/** Stands in for the browser's `Image`: `shows` says whether what is at an address is a picture. Returns how to take it back. */
export function installImage(shows: (src: string) => Promise<boolean>): () => void {
  const before = Object.getOwnPropertyDescriptor(globalThis, "Image");
  Object.defineProperty(globalThis, "Image", {
    configurable: true,
    value: class {
      onload?: () => void;
      onerror?: () => void;
      set src(src: string) {
        void shows(src).then(
          (shown) => (shown ? this.onload?.() : this.onerror?.()),
          () => this.onerror?.(),
        );
      }
    },
  });
  return () => {
    if (before) Object.defineProperty(globalThis, "Image", before);
    else Reflect.deleteProperty(globalThis, "Image");
  };
}
