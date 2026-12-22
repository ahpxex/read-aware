/** What the touch reader's sentence menu offers: the actions of its row, and the rest behind More. */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { createRef } from "react";
import { sentenceMode } from "@tests/fixtures/sentence-mode";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { ReaderHoldMenu } from "../components/ReaderHoldMenu";
import { useTextUnitHoldActions } from "./useTextUnitHoldActions";

let app: AppDom;
let asked: string[];
beforeEach(async () => {
  app = await installAppDom();
  app.native.answer("text_services_list", { lookUp: false, share: false, apps: [] });
  asked = [];
});
afterEach(() => app.cleanup());

type Options = Partial<Parameters<typeof useTextUnitHoldActions>[0]>;
const say = (what: string) => () => void asked.push(what);

function Menu({ moreOpen, ...options }: Options & { moreOpen: boolean }) {
  const menu = useTextUnitHoldActions({
    mode: sentenceMode,
    unitId: "sentence",
    tapToAdvance: true,
    canStep: true,
    canReturn: true,
    returnPending: false,
    canAnnotate: true,
    askAiEnabled: true,
    readAloud: { available: true, playing: false, canStart: true, toggle: say("read aloud") },
    pluginInput: null,
    systemText: null,
    on: {
      highlight: say("highlight"),
      underline: say("underline"),
      addNote: say("note"),
      askAI: say("ask"),
      copy: say("copy"),
      prev: say("previous"),
      next: say("next"),
      returnToCurrent: say("return"),
      unitChange: (unit) => asked.push(`by ${unit}`),
      openPanel: (panel) => asked.push(`open ${panel}`),
      exit: say("exit"),
    },
    ...options,
  });
  return (
    <ReaderHoldMenu
      {...menu}
      state={{ anchor: { x: 200, y: 300 }, sliding: false, hovered: null, moreOpen }}
      menuRef={createRef()}
      onMoreOpenChange={() => {}}
      onClose={() => {}}
    />
  );
}
const row = () => app.within(app.screen.getByRole("toolbar", { name: "Read by sentence" }));
const labels = (items: HTMLElement[]) => items.map((item) => item.getAttribute("aria-label") ?? item.textContent);
/** The row's own actions; More, last, only opens the rest. */
const offered = () => labels(row().getAllByRole("button")).slice(0, -1);
const more = () => labels([...app.screen.queryAllByRole("menuitem"), ...app.screen.queryAllByRole("menuitemcheckbox")]);

test("the row does to the sentence what each action says", async () => {
  await app.render(<Menu moreOpen={false} />);
  expect(offered()).toEqual(["Highlight", "Underline", "Add a note", "Ask AI about this", "Copy", "Read aloud"]);
  for (const name of offered()) await app.user.click(row().getByRole("button", { name: name! }));
  expect(asked).toEqual(["highlight", "underline", "note", "ask", "copy", "read aloud"]);
});

test("what cannot be done just now is off, and what is off in the settings is not there", async () => {
  await app.render(<Menu moreOpen={false} canAnnotate={false} />);
  const off = () =>
    labels(
      row()
        .getAllByRole<HTMLButtonElement>("button")
        .filter((button) => button.disabled),
    );
  expect(off()).toEqual(["Highlight", "Underline", "Add a note", "Ask AI about this"]);
  await app.render(
    <Menu
      moreOpen={false}
      askAiEnabled={false}
      readAloud={{ available: false, playing: false, canStart: false, toggle: () => {} }}
    />,
  );
  expect(offered()).toEqual(["Highlight", "Underline", "Add a note", "Copy"]);
});

test("a sentence being read aloud can be stopped, though another could not start", async () => {
  const readAloud = { available: true, playing: true, canStart: false, toggle: say("stop") };
  await app.render(<Menu moreOpen={false} readAloud={readAloud} />);
  await app.user.click(row().getByRole("button", { name: "Stop reading aloud", pressed: true }));
  expect(asked).toEqual(["stop"]);
  await app.render(<Menu moreOpen={false} readAloud={{ ...readAloud, playing: false }} />);
  expect(row().getByRole<HTMLButtonElement>("button", { name: "Read aloud" }).disabled).toBe(true);
});

const pick = async (name: string) => {
  const item = [
    ...app.screen.queryAllByRole("menuitem", { name }),
    ...app.screen.queryAllByRole("menuitemcheckbox", { name }),
  ];
  expect(item).toHaveLength(1);
  await app.user.click(item[0]!);
};

test("More steps back, changes the unit, opens the panels and leaves the mode", async () => {
  await app.render(<Menu moreOpen />);
  // The page itself takes the step on, by a tap.
  expect(more()).not.toContain("Next sentence");
  for (const name of [
    "Previous sentence",
    "Back to current sentence",
    "By paragraph",
    "Table of contents",
    "Notes",
    "Reading appearance",
    "Chat",
    "Exit reading by sentence",
  ])
    await pick(name);
  expect(asked).toEqual([
    "previous",
    "return",
    "by paragraph",
    "open toc",
    "open annotations",
    "open appearance",
    "open chat",
    "exit",
  ]);
});

test("where a tap does not step, More does; reading by paragraph names paragraphs and goes back to sentences", async () => {
  await app.render(<Menu moreOpen tapToAdvance={false} unitId="paragraph" />);
  await pick("Next paragraph");
  await pick("By paragraph");
  expect(asked).toEqual(["next", "by sentence"]);
});
