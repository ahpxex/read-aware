import type { ReactNode } from "react";

/** One action of the bar over selected or marked words, wherever it shows: an icon in the bar, or a row behind "more". */
export type BarAction = {
  /** Its id in the user's arrangement (`core:copy`, `question:…`, `plugin:…`, `textapp:…`). */
  id: string;
  label: string;
  /** What its row behind "more" says, where that differs. */
  rowLabel?: string;
  /** Says more than the label on hover (why it is disabled). */
  tooltip?: string;
  renderIcon: (size: number) => ReactNode;
  run: () => void;
  disabled?: boolean;
  checked?: boolean;
  /** Drawn as just done ("Copied"). */
  done?: boolean;
};

export const isPluginAction = (action: { id: string }) => action.id.startsWith("plugin:");
