// Understudy: an isolated instance never takes the system's focus, yet a test
// acts as the user at this window. The page reports that it has focus, as
// browser automation emulates focus for its pages, so logic that waits for
// the user's attention (time counted while the window is in front) runs.
// Only this window's own document: other documents keep the real answer.
(() => {
  const hasFocus = Document.prototype.hasFocus;
  Object.defineProperty(Document.prototype, "hasFocus", {
    configurable: true,
    writable: true,
    value: function () {
      return this.defaultView === window || hasFocus.call(this);
    },
  });
})();
