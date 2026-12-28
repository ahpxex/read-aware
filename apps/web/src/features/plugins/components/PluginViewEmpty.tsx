import type { ReactNode } from "react";
import { Body } from "@read-aware/ui";

/**
 * A plugin list, table or tree with nothing to show: one muted line, the way
 * the app's own panels say it (MarksBrowser, ReaderNotesList). The page-sized
 * EmptyState set a plugin's sentence ("No bookmarks yet — press ⌘D to add
 * one.") as a bold headline inside a dialog or popover.
 */
export function PluginViewEmpty({ children }: { children: ReactNode }) {
  return (
    <Body size="sm" className="py-4 text-fg-muted">
      {children}
    </Body>
  );
}
