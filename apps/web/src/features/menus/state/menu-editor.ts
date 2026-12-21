/**
 * State the Customize editors share. A page moved from its menu can land in
 * another editor (primary navigation ↔ shelf header), so the item that should
 * get focus once the new arrangement renders is shared by every editor, and
 * the editor showing it takes it.
 */
import { atom } from "jotai";
import type { MenuItemRef } from "./menu-config";

export const menuMoveFocusAtom = atom<MenuItemRef | null>(null);
