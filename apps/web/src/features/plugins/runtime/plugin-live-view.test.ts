import { expect, spyOn, test } from "bun:test";
import type { PluginReactionEvent, PluginViewContent, PluginViewUpdate } from "@read-aware/plugin-types";
import { deferred } from "@tests/helpers/entity-host";
import { createLiveView } from "./plugin-live-view";

const text = (markdown: string): PluginViewContent => ({ kind: "markdown", markdown });
const settle = () => Bun.sleep(0);

function fixture(render: () => PluginViewContent | Promise<PluginViewContent>) {
  const shown: PluginViewUpdate[] = [];
  const events: (PluginReactionEvent | undefined)[] = [];
  const state = { status: "applied" as "applied" | "inactive", ended: 0, gate: null as Promise<void> | null };
  let changed!: (event?: PluginReactionEvent) => Promise<void>;
  const open = async () => {
    const view = await createLiveView((event) => async (_channel, update) => {
      events.push(event);
      shown.push(update);
      if (state.gate) await state.gate;
      return { status: state.status };
    })(render, (notify) => {
      changed = notify;
      return [{ dispose: () => state.ended++ }, { dispose: () => state.ended++ }];
    });
    return { view, subscription: await view.live!.subscribe({ id: "frame" }) };
  };
  return { shown, events, state, open, changed: (event?: PluginReactionEvent) => changed(event) };
}

test("a view opens as things stand, and shows what they have become once it is in sight and after each change", async () => {
  let now = "one";
  const f = fixture(() => text(now));
  const { view, subscription } = await f.open();
  expect(view).toMatchObject({ markdown: "one" });
  await settle();
  now = "two";
  await f.changed();
  expect(f.shown).toMatchObject([
    { revision: 1, view: { markdown: "one" } },
    { revision: 2, view: { markdown: "two" } },
  ]);
  subscription.dispose();
  subscription.dispose();
  expect(f.state.ended).toBe(2);
  await f.changed();
  expect(f.shown).toHaveLength(2);
});

test("changes that come while one is being shown are shown as one, and none is lost", async () => {
  let count = 0;
  const f = fixture(() => text(String(count)));
  await f.open();
  await settle();
  const gate = deferred();
  f.state.gate = gate.promise;
  const all: Promise<void>[] = [];
  for (; count < 5; count++) all.push(f.changed());
  f.state.gate = null;
  gate.resolve();
  await Promise.all(all);
  expect(f.shown.at(-1)!.view).toMatchObject({ markdown: "5" });
  expect(f.shown.length).toBeLessThan(5);
  // Right as the last one ends, before anything else ran.
  const last = f.changed().then(() => {
    count = 6;
    return f.changed();
  });
  await last;
  expect(f.shown.at(-1)!.view).toMatchObject({ markdown: "6" });
});

test("a change brought by an event is shown in its context, and one the showing itself caused is not", async () => {
  const f = fixture(() => text(""));
  await f.open();
  await settle();
  const event = { reaction: { status: "ready" } } as unknown as PluginReactionEvent;
  await f.changed(event);
  expect(f.events).toEqual([undefined, event]);
  await f.changed({ reaction: { status: "cycle" } } as unknown as PluginReactionEvent);
  expect(f.shown).toHaveLength(2);
});

test("a view that could not be made stays as it was until the next change, and one no longer there is left alone", async () => {
  const warned = spyOn(console, "warn").mockImplementation(() => {});
  try {
    let broken = false;
    const f = fixture(() => {
      if (broken) throw new Error("unreadable");
      return text("fine");
    });
    await f.open();
    await settle();
    broken = true;
    await f.changed();
    expect(warned).toHaveBeenCalledTimes(1);
    expect(f.shown).toHaveLength(1);
    broken = false;
    f.state.status = "inactive";
    await f.changed();
    await f.changed();
    expect(f.shown).toHaveLength(2);
  } finally {
    warned.mockRestore();
  }
});
