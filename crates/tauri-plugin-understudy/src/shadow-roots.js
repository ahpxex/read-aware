// Understudy: keeps a reference to every shadow root, closed ones included,
// so locators can search inside components that close theirs. The page sees
// the same roots and the same attachShadow results as without it.
(() => {
  if (Object.prototype.hasOwnProperty.call(window, "__understudyShadowRoots")) return;
  const roots = new WeakMap();
  Object.defineProperty(window, "__understudyShadowRoots", { value: roots });
  const attachShadow = Element.prototype.attachShadow;
  Element.prototype.attachShadow = function (init) {
    const root = attachShadow.call(this, init);
    roots.set(this, root);
    return root;
  };
})();
