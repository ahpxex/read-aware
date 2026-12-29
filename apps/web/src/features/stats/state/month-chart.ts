/**
 * Whether a month is drawn as a calendar above its days. Off until asked for:
 * the days say it already. Device-local, like the shelf's layout.
 */
import { atom, getDefaultStore } from "jotai";
import { atomWithLazy } from "jotai/utils";
import { localKV, onLocalKVChange } from "@/platform/local-store";

export const MONTH_CHART_KEY = "read-aware-stats-month-chart";

const read = () => localKV.getItem(MONTH_CHART_KEY) === "shown";
// Read on first use, not at import: importing the feature must not touch storage.
const base = atomWithLazy<boolean>(read);
onLocalKVChange((key) => {
  if (key === MONTH_CHART_KEY) getDefaultStore().set(base, read());
});

export const monthChartShownAtom = atom(
  (get) => get(base),
  (_get, set, shown: boolean) => {
    set(base, shown);
    localKV.setItem(MONTH_CHART_KEY, shown ? "shown" : "hidden");
  },
);
