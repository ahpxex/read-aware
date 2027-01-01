import type { Meta, StoryObj } from "@storybook/react-vite";
import { useEffect, useState } from "react";
import { expect, waitFor } from "storybook/test";
import { Spinner } from "@read-aware/ui";
import pageScript from "../../../../../desktop/src-tauri/src/plugin_drawing/drawing.js?raw";
import pageStyle from "../../../../../desktop/src-tauri/src/plugin_drawing/drawing.css?raw";
import type { PluginDrawing } from "../lib/plugin-types";
import { normalizePluginView } from "../lib/plugin-view";
import { registerPluginDrawingOwner } from "../lib/plugin-drawing";
import { decodePluginCallbacks } from "../runtime/plugin-callback-wire";
import { PluginDrawingBody } from "./PluginDrawingBody";

type Flaw = "no script";
/** A drawing as a plugin writes one, in one file: the app serves the two of its own, here they are put in. */
const page = (flaw?: Flaw, controls?: boolean) => `<!doctype html><html><head><meta charset="utf-8"><style>${pageStyle}
  svg { display: block; width: 100%; } circle { fill: none; stroke: var(--ra-border-strong); }
  text { fill: var(--ra-fg); font: 13px var(--ra-font-serif); text-anchor: middle; }
  p { margin: 8px 0; color: var(--ra-fg-muted); } form { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }</style>
  ${flaw !== "no script" ? `<script src="data:text/javascript,${encodeURIComponent(pageScript)}"></script>` : ""}</head>
  <body><svg viewBox="0 0 600 160"></svg><p></p>${controls ? '<form><input placeholder="A name" aria-label="Name"><select aria-label="Of"><option>The family</option></select><button>Count again</button><label><input type="checkbox" checked> Everyone</label></form>' : ""}<script>
  window.readaware?.onChange(({ people }) => {
    document.querySelector("svg").innerHTML = people.map((name, i) =>
      '<g tabindex="0" role="button" aria-label="' + name + '"><circle cx="' + (100 + i * 200) + '" cy="70" r="46"/><text x="' + (100 + i * 200) + '" y="140">' + name + "</text></g>").join("");
    document.querySelector("p").textContent = people.length + " people";
  });
  document.querySelector("svg").onclick = () => readaware.send("again");
  </script></body></html>`;

type FixtureProps = { flaw?: Flaw; controls?: boolean; height?: PluginDrawing["height"] };

function DrawingFixture({ flaw, controls, height }: FixtureProps) {
  const [view, setView] = useState<PluginDrawing | null>(null);
  const [heard, setHeard] = useState(0);
  useEffect(() => {
    const activation = new AbortController();
    const url = URL.createObjectURL(new Blob([page(flaw, controls)], { type: "text/html" }));
    registerPluginDrawingOwner(activation.signal, { url: () => url, allowed: true });
    const view = normalizePluginView(
      decodePluginCallbacks(
        {
          data: {
            kind: "blocks",
            blocks: [
              {
                kind: "drawing",
                page: "people.html",
                title: "People of the book",
                height,
                data: { people: ["Dmitri", "Ivan", "Alyosha"] },
              },
            ],
          },
          callbacks: [],
        },
        () => null,
        undefined,
        activation.signal,
      ),
    );
    const shown = view.kind === "blocks" ? view.blocks[0] : undefined;
    if (shown?.kind === "drawing") {
      shown.onMessage = () => setHeard((count) => count + 1);
      setView(shown);
    }
    return () => {
      activation.abort();
      URL.revokeObjectURL(url);
    };
  }, [flaw, controls, height]);
  if (!view) return <Spinner size="sm" />;
  return (
    <>
      <PluginDrawingBody
        view={view}
        patience={flaw === "no script" ? 300 : undefined}
        onResult={async (run) => {
          await run();
        }}
      />
      <p className="mt-3 text-caption text-fg-muted">Heard from the drawing: {heard}</p>
    </>
  );
}

const meta = {
  title: "Interface/Plugins/PluginDrawingBody",
  component: DrawingFixture,
  parameters: { layout: "padded" },
  decorators: [
    (Story) => (
      <div className="max-w-xl">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof DrawingFixture>;
export default meta;
type Story = StoryObj<typeof meta>;

/** As tall as what it holds, in the app's type and colors. */
export const Default: Story = {
  play: async ({ canvas }) => {
    const frame = await canvas.findByTitle("People of the book");
    await waitFor(async () => {
      await expect(frame.getBoundingClientRect().height).toBeGreaterThan(170);
      await expect(frame).toBeVisible();
    });
  },
};
export const FixedHeight: Story = { args: { height: 120 } };
/** A drawing that does not load the app's script, or is not there. */
export const NotShown: Story = {
  args: { flaw: "no script" },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText("This drawing couldn’t be shown.")).toBeVisible();
  },
};
/** Controls of its own look like the app's until its styles say otherwise. */
export const WithControls: Story = { args: { controls: true } };
