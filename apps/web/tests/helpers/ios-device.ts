/** The test runs as on an iPhone until the returned function is called; `installAppDom` first. */
export function standInIPhone(): () => void {
  const saved = Object.getOwnPropertyDescriptor(navigator, "userAgent");
  Object.defineProperty(navigator, "userAgent", {
    configurable: true,
    value: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15",
  });
  return () => {
    if (saved) Object.defineProperty(navigator, "userAgent", saved);
    else Reflect.deleteProperty(navigator, "userAgent");
  };
}
