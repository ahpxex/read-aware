/**
 * The plugin actions that may say what they have to say as soon as words are
 * selected (`glance`). Each is asked about every selection, and whether it
 * answers is its own setting, on its own page: the app has no switch for it.
 */
import { atom } from "jotai";
import { actionEnabled, actionVisible } from "../lib/plugin-action-state";
import type { RegisteredSelectionAction } from "../lib/plugin-types";
import { selectionActionsAtom } from "./contributions";

export const glancingActionsAtom = atom<readonly RegisteredSelectionAction[]>((get) =>
  get(selectionActionsAtom).filter((action) => action.glance && actionVisible(action) && actionEnabled(action)),
);
