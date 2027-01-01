/**
 * What a plugin's view can hold by name and this feature does not draw itself:
 * the parts of the app's own pages (`{ kind: "block", block: "shelf.wall" }`),
 * books as the shelf shows them, and other blocks. The app, which knows the
 * features they come from, hands them in once around everything.
 */
import { createContext, type ComponentType, type ReactNode } from "react";
import type { AppBlockName } from "@read-aware/core";
import type { PluginBlock } from "./plugin-types";

export type AppParts = {
  blocks: Record<AppBlockName, ComponentType>;
  /** Books as the shelf shows them (`{ kind: "books" }`). */
  Books: ComponentType<Omit<Extract<PluginBlock, { kind: "books" }>, "kind">>;
  /** A plugin's block, by its key. */
  PluginBlock: ComponentType<{ name: string }>;
  /** A page that shows books: gives what stands on it a scope, a selection and the tools for it. */
  Page: ComponentType<{
    /** What the page is called, where it is not the library's own. */
    title?: string;
    /** `shelf` is set like the library page, `column` like a plugin's other pages; `bare` has nothing around it. */
    shape: "shelf" | "column" | "bare";
    children: ReactNode;
  }>;
};

export const AppPartsContext = createContext<AppParts | null>(null);

/**
 * What a block has to itself: the whole `page`, where the app's parts may
 * stand, or the place of the `covers`. In both the books it shows are the
 * page's, to be selected and dragged. Null for one that stands beside or among
 * other things, and for anything that opens over the page.
 */
export const BlockRoomContext = createContext<"page" | "covers" | null>(null);
