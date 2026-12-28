import { expect, test } from "bun:test";
import { JSDOM } from "jsdom";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { initI18n } from "@/i18n";
import type { PluginFormField, PluginFormValues, PluginFormView } from "../lib/plugin-types";
import { PluginFormViewBody } from "./PluginFormViewBody";

const weekdays: PluginFormField = {
  kind: "multiChoice",
  id: "weekdays",
  label: "Repeat on",
  value: ["mon"],
  options: [
    { value: "mon", label: "Mon" },
    { value: "wed", label: "Wed" },
    { value: "fri", label: "Fri" },
  ],
  minSelected: 1,
  helperText: "Pick the days it rings.",
};

/** A reminder-shaped form; every submit the host lets through lands in `submitted`. */
function reminderForm(submitted: PluginFormValues[], fields: PluginFormField[] = []): PluginFormView {
  return {
    kind: "form",
    fields: [
      {
        kind: "choice",
        id: "repeat",
        label: "Repeat",
        value: "weekly",
        options: [
          { value: "once", label: "Once" },
          { value: "weekly", label: "Weekly" },
        ],
      },
      { ...weekdays, visibleWhen: { field: "repeat", equals: "weekly" } },
      ...fields,
    ],
    submitLabel: "Save",
    onSubmit: (values) => {
      submitted.push(values);
    },
  };
}

async function mount(view: PluginFormView) {
  await initI18n("en");
  const dom = new JSDOM("<!doctype html><div id='root'></div>");
  const globals = {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  const saved = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals))
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  const root = createRoot(dom.window.document.getElementById("root")!);
  await act(async () => {
    root.render(<PluginFormViewBody view={view} busy={false} onResult={async (run) => (await run()) ?? undefined} />);
  });
  const document = dom.window.document;
  const checkbox = (label: string) =>
    [...document.querySelectorAll<HTMLInputElement>("input[type=checkbox]")].find(
      (input) => document.querySelector(`label[for="${input.id}"]`)?.textContent === label,
    )!;
  /** The fieldset a group legend names. */
  const group = (legend: string) =>
    [...document.querySelectorAll("fieldset")].find(
      (set) => set.querySelector(":scope > legend")?.textContent === legend,
    );
  return {
    document,
    checkbox,
    group,
    click: (element: HTMLElement) => act(async () => element.click()),
    submit: () =>
      act(async () => {
        [...document.querySelectorAll("button")].find((button) => button.textContent === "Save")!.click();
      }),
    async unmount() {
      await act(async () => root.unmount());
      for (const [key, descriptor] of saved) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else delete (globalThis as Record<string, unknown>)[key];
      }
    },
  };
}

test("a multiChoice field is one labelled group of checkboxes whose selection submits in option order", async () => {
  const submitted: PluginFormValues[] = [];
  const view = await mount(reminderForm(submitted));
  try {
    const group = view.group("Repeat on")!;
    expect(group.querySelector("legend")!.textContent).toBe("Repeat on");
    expect(group.textContent).toContain("Pick the days it rings.");
    expect(view.checkbox("Mon").checked).toBe(true);
    await view.click(view.checkbox("Fri"));
    await view.click(view.checkbox("Wed"));
    await view.submit();
    expect(submitted).toEqual([{ repeat: "weekly", weekdays: ["mon", "wed", "fri"] }]);
  } finally {
    await view.unmount();
  }
});

test("too few selections stay on the form as a field error and never reach the plugin", async () => {
  const submitted: PluginFormValues[] = [];
  const view = await mount(reminderForm(submitted));
  try {
    await view.click(view.checkbox("Mon"));
    await view.submit();
    expect(submitted).toEqual([]);
    const group = view.group("Repeat on")!;
    expect(group.getAttribute("aria-invalid")).toBe("true");
    const error = view.document.getElementById(group.getAttribute("aria-describedby")!)!;
    expect(error.textContent).toBe("Choose at least 1 option.");
    // Picking a day clears the error; the next submit goes through.
    await view.click(view.checkbox("Wed"));
    expect(group.hasAttribute("aria-invalid")).toBe(false);
    await view.submit();
    expect(submitted).toEqual([{ repeat: "weekly", weekdays: ["wed"] }]);
  } finally {
    await view.unmount();
  }
});

test("a hidden multiChoice is not checked on submit", async () => {
  const submitted: PluginFormValues[] = [];
  const view = await mount(reminderForm(submitted));
  try {
    await view.click(view.checkbox("Mon"));
    const once = [...view.document.querySelectorAll("button")].find((button) => button.textContent === "Once")!;
    await view.click(once);
    expect(view.group("Repeat on")).toBeUndefined();
    await view.submit();
    expect(submitted).toEqual([{ repeat: "once", weekdays: [] }]);
  } finally {
    await view.unmount();
  }
});

test("a date renders the shared year, month and day dropdowns, and a stored date outside its bounds is a field error", async () => {
  const submitted: PluginFormValues[] = [];
  const view = await mount(
    reminderForm(submitted, [
      { kind: "date", id: "date", label: "Date", value: "2026-12-31", min: "2027-01-01", max: "2027-12-31" },
    ]),
  );
  try {
    const names = [...view.document.querySelectorAll("[role=combobox]")].map((box) => box.getAttribute("aria-label"));
    expect(names).toEqual(expect.arrayContaining(["Date — Year", "Date — Month", "Date — Day"]));
    await view.submit();
    expect(submitted).toEqual([]);
    expect(view.document.body.textContent).toContain("Choose a date from Jan 1, 2027 to Dec 31, 2027.");
  } finally {
    await view.unmount();
  }
});

test("maxLength reaches the text input and textarea, and a longer stored value is refused, not truncated", async () => {
  const submitted: PluginFormValues[] = [];
  const view = await mount(
    reminderForm(submitted, [
      { kind: "text", id: "title", label: "Title", value: "Read for twenty minutes", maxLength: 10 },
      { kind: "textarea", id: "note", label: "Note", value: "Short", maxLength: 200 },
    ]),
  );
  try {
    expect(view.document.querySelector("input[type=text]")!.getAttribute("maxlength")).toBe("10");
    expect(view.document.querySelector("textarea")!.getAttribute("maxlength")).toBe("200");
    await view.submit();
    expect(submitted).toEqual([]);
    expect(view.document.body.textContent).toContain("Use at most 10 characters.");
    expect(view.document.querySelector<HTMLInputElement>("input[type=text]")!.value).toBe("Read for twenty minutes");
  } finally {
    await view.unmount();
  }
});

test("a number out of its range says so under the field, and one between two steps is taken", async () => {
  // The browser's own check knows the bounds and the step too, and would hold the form back without a word of the app's.
  const outside: PluginFormValues[] = [];
  let view = await mount(
    reminderForm(outside, [{ kind: "number", id: "days", label: "Days", value: 30, min: 1, max: 9 }]),
  );
  try {
    await view.submit();
    expect(outside).toEqual([]);
    expect(view.document.body.textContent).toContain("Enter a number from 1 to 9.");
  } finally {
    await view.unmount();
  }
  const between: PluginFormValues[] = [];
  view = await mount(reminderForm(between, [{ kind: "number", id: "hours", label: "Hours", value: 1.5, step: 1 }]));
  try {
    await view.submit();
    expect(between).toMatchObject([{ hours: 1.5 }]);
  } finally {
    await view.unmount();
  }
});
