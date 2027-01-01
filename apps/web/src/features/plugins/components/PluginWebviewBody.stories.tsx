import type { Meta, StoryObj } from "@storybook/react-vite";
import { useEffect, useState } from "react";
import { expect, waitFor } from "storybook/test";
import { Spinner } from "@read-aware/ui";
import pageScript from "../../../../../desktop/src-tauri/src/plugin_page/page.js?raw";
import pageStyle from "../../../../../desktop/src-tauri/src/plugin_page/page.css?raw";
import type { PluginWebview } from "../lib/plugin-types";
import { normalizePluginView } from "../lib/plugin-view";
import { registerPluginWebviewOwner } from "../lib/plugin-webview";
import { decodePluginCallbacks } from "../runtime/plugin-callback-wire";
import { PluginWebviewBody } from "./PluginWebviewBody";

/** A page as a plugin writes one, in one file: the app serves the two of its own, here they are put in. */
const page = (withScript: boolean) => `<!doctype html><html><head><meta charset="utf-8"><style>${pageStyle}
  svg { display: block; width: 100%; } circle { fill: none; stroke: var(--ra-border-strong); }
  text { fill: var(--ra-fg); font: 13px var(--ra-font-serif); text-anchor: middle; }
  p { margin: 8px 0; color: var(--ra-fg-muted); }</style>
  ${withScript ? `<script src="data:text/javascript,${encodeURIComponent(pageScript)}"></script>` : ""}</head>
  <body><svg viewBox="0 0 600 160"></svg><p></p><button>Count again</button><script>
  window.readaware?.onChange(({ people }) => {
    document.querySelector("svg").innerHTML = people.map((name, i) =>
      '<circle cx="' + (100 + i * 200) + '" cy="70" r="46"/><text x="' + (100 + i * 200) + '" y="140">' + name + "</text>").join("");
    document.querySelector("p").textContent = people.length + " people";
  });
  document.querySelector("button").onclick = () => readaware.send("again");
  </script></body></html>`;

function WebviewFixture({ broken = false, height }: { broken?: boolean; height?: PluginWebview["height"] }) {
  const [view, setView] = useState<PluginWebview | null>(null);
  const [heard, setHeard] = useState(0);
  useEffect(() => {
    const activation = new AbortController();
    const url = URL.createObjectURL(new Blob([page(!broken)], { type: "text/html" }));
    registerPluginWebviewOwner(activation.signal, { url: () => url, allowed: true });
    const shown = normalizePluginView(
      decodePluginCallbacks(
        {
          data: {
            kind: "webview",
            page: "people.html",
            title: "People of the book",
            height,
            data: { people: ["Dmitri", "Ivan", "Alyosha"] },
          },
          callbacks: [],
        },
        () => null,
        undefined,
        activation.signal,
      ),
    );
    if (shown.kind === "webview") {
      shown.onMessage = () => setHeard((count) => count + 1);
      setView(shown);
    }
    return () => {
      activation.abort();
      URL.revokeObjectURL(url);
    };
  }, [broken, height]);
  if (!view) return <Spinner size="sm" />;
  return (
    <>
      <PluginWebviewBody
        view={view}
        patience={broken ? 300 : undefined}
        onResult={async (run) => {
          await run();
        }}
      />
      <p className="mt-3 text-caption text-fg-muted">Heard from the page: {heard}</p>
    </>
  );
}

const meta = {
  title: "Interface/Plugins/PluginWebviewBody",
  component: WebviewFixture,
  parameters: { layout: "padded" },
  decorators: [
    (Story) => (
      <div className="max-w-xl">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof WebviewFixture>;
export default meta;
type Story = StoryObj<typeof meta>;

/** As tall as what the page holds, in the app's type and colors. */
export const Default: Story = {
  play: async ({ canvas }) => {
    const frame = await canvas.findByTitle("People of the book");
    await waitFor(async () => {
      await expect(frame.getBoundingClientRect().height).toBeGreaterThan(200);
      await expect(frame).toBeVisible();
    });
  },
};
export const FixedHeight: Story = { args: { height: 120 } };
/** A page that does not load the app's script, or is not there. */
export const NotShown: Story = {
  args: { broken: true },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText("This page couldn’t be shown.")).toBeVisible();
  },
};
