/**
 * Whether motion is off, by the app's setting, e-ink or the system. The app
 * decides and stamps its answer on the document root, where CSS reads it too;
 * motion driven from script asks here.
 */
export function motionReduced(): boolean {
  return document.documentElement.dataset.motion === "reduced";
}
