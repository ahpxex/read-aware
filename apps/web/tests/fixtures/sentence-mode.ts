/** A registered text-unit reading mode, as a plugin contributes one: by sentence, or by paragraph. */
import type { RegisteredReaderMode } from "@/features/plugins/lib/plugin-types";

const text = (value: string) => ({ default: value });

export const sentenceMode: RegisteredReaderMode = {
  id: "sentence",
  pluginId: "sentence-reader",
  pluginName: "Sentence Reader",
  key: "sentence-reader:sentence",
  kind: "text-unit-navigator",
  icon: "paragraph",
  units: [
    {
      id: "sentence",
      label: text("By sentence"),
      previousLabel: text("Previous sentence"),
      nextLabel: text("Next sentence"),
    },
    {
      id: "paragraph",
      label: text("By paragraph"),
      previousLabel: text("Previous paragraph"),
      nextLabel: text("Next paragraph"),
      icon: "paragraph",
    },
  ],
  defaultUnitId: "sentence",
  copy: {
    title: text("Read by sentence"),
    enable: text("Start reading by sentence"),
    exit: text("Exit reading by sentence"),
    returnToCurrent: text("Back to current sentence"),
    showToolbars: text("Show toolbars"),
    moreActions: text("More actions"),
    collapseActions: text("Collapse actions"),
    menuLabel: text("Sentence navigator"),
    shortcuts: { description: text("Active while reading by sentence."), volumeKeys: text("Step with volume keys") },
  },
  segmentText: ({ text: source }) => [{ start: 0, end: source.length }],
};
