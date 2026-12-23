/**
 * The app header's layout at real widths: the primary navigation (centred, or
 * at the start of a phone's header) must never overlap the icon groups at the edges, and it keeps its natural width,
 * the edge icons folding into the dots menu instead (see
 * `useHeaderClusterCapacity`). Each case loads `app-header.html`, the header
 * at its most crowded, into an iframe that is the window at that width.
 */
type Result = { name: string; passed: boolean; details?: string };

/** 640px is a phone layout (under 48rem); the others are desktop windows. */
const WIDTHS = [640, 800, 900, 1280];
const CHROMES = ["mac", "custom"] as const;
const READY_TIMEOUT_MS = 30_000;

type FrameWindow = Window & { __appHeaderReady?: boolean };

function nextFrame(view: Window): Promise<void> {
  return new Promise((resolve) => view.requestAnimationFrame(() => resolve()));
}

async function loadHeader(width: number, chrome: string): Promise<HTMLIFrameElement> {
  const frame = document.createElement("iframe");
  frame.style.cssText = `width:${width}px;height:160px;border:0;display:block`;
  frame.src = new URL(`app-header.html?chrome=${chrome}`, location.href).href;
  document.body.append(frame);
  const deadline = Date.now() + READY_TIMEOUT_MS;
  for (;;) {
    const view = frame.contentWindow as FrameWindow | null;
    if (view?.__appHeaderReady) break;
    if (Date.now() > deadline) throw new Error(`The header frame did not render within ${READY_TIMEOUT_MS} ms`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  const view = frame.contentWindow!;
  await view.document.fonts.ready;
  // Web fonts change the navigation's width; let the header re-measure and
  // render the capacity that width gives until two reads agree.
  let previous = "";
  for (let attempt = 0; attempt < 20; attempt++) {
    await nextFrame(view);
    await nextFrame(view);
    const snapshot = [...view.document.querySelectorAll("header button")]
      .map((button) => Math.round(button.getBoundingClientRect().left))
      .join(",");
    if (snapshot === previous) break;
    previous = snapshot;
  }
  return frame;
}

type Box = { label: string; left: number; right: number };

const describeBox = (box: Box) => `${box.label} [${box.left.toFixed(1)}, ${box.right.toFixed(1)}]`;

function measure(doc: Document): string[] {
  const problems: string[] = [];
  const header = doc.querySelector("header");
  const row = header?.querySelector<HTMLElement>(":scope > div:not([aria-hidden])");
  const nav = row?.querySelector("nav");
  const track = nav && [...row!.children].find((child): child is HTMLElement => child.contains(nav));
  if (!header || !row || !nav || !track) return ["the header's navigation was not found"];
  if (nav.querySelectorAll("button").length === 0) problems.push("the navigation shows no destination");

  const trackRect = track.getBoundingClientRect();
  const trackBox: Box = { label: "navigation", left: trackRect.left, right: trackRect.right };
  // Every visible control at the edges: both sides of the navigation and the caption controls.
  const edgeControls = [...header.querySelectorAll<HTMLElement>("button")].filter(
    (button) => !track.contains(button) && !button.closest('[aria-hidden="true"]'),
  );
  if (edgeControls.length === 0) problems.push("no edge control rendered");
  const rowRect = row.getBoundingClientRect();
  for (const control of edgeControls) {
    const rect = control.getBoundingClientRect();
    if (rect.width === 0) continue;
    const label = control.getAttribute("aria-label") ?? control.textContent?.trim() ?? "button";
    const box: Box = { label, left: rect.left, right: rect.right };
    if (box.left < trackBox.right - 0.5 && trackBox.left < box.right - 0.5)
      problems.push(`${describeBox(box)} overlaps the ${describeBox(trackBox)}`);
    if (box.left < rowRect.left - 0.5 || box.right > rowRect.right + 0.5)
      problems.push(`${describeBox(box)} lies outside the header [${rowRect.left}, ${rowRect.right}]`);
  }
  // The navigation is canonical: never clipped or scrolled to make room.
  if (track.scrollWidth > track.clientWidth + 1)
    problems.push(`the navigation is clipped: ${track.scrollWidth}px wide in a ${track.clientWidth}px box`);
  return problems;
}

export async function runAppHeaderLayoutRegressions(): Promise<Result[]> {
  const results: Result[] = [];
  for (const chrome of CHROMES) {
    for (const width of WIDTHS) {
      const name = `${chrome} header at ${width}px keeps the navigation whole and clear of the edge icons`;
      const frame = await loadHeader(width, chrome);
      try {
        const problems = measure(frame.contentDocument!);
        results.push({ name, passed: problems.length === 0, details: problems.join("\n") || undefined });
      } finally {
        frame.remove();
      }
    }
  }
  return results;
}
