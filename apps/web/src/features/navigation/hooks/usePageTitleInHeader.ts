import { usePrimaryNavPlacement } from "@/features/menus";

/** Whether the header shows what the page shows (`PageTitle`), so that the page itself need not. */
export function usePageTitleInHeader(): boolean {
  return usePrimaryNavPlacement() === "bottom";
}
