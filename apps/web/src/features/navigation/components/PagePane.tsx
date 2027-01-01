import type { ReactNode } from "react";
import { ScrollArea } from "@read-aware/ui";
import { cn } from "@read-aware/ui/cn";
import { PageContext } from "@/state/page";
import type { TopNav } from "@/state/ui";
import type { PageSwipe } from "../lib/page-swipe";

type PagePaneProps = {
  page: TopNav;
  /** The page that shows; another one is only passing by, out of reach. */
  current: TopNav;
  swipe: PageSwipe<TopNav> | null;
  /** The page a swipe brought in (`usePageSwipe`), which plays no entrance on top. */
  slidIn: TopNav | null;
  /** Sideways movement is the pages', not the browser's. */
  swipeable: boolean;
  children: ReactNode;
};

/** One page of the app, scrolling on its own, in its place on the track that a swipe moves. */
export function PagePane({ page, current, swipe, slidIn, swipeable, children }: PagePaneProps) {
  const side = swipe?.to === page ? swipe.side : 0;
  return (
    <ScrollArea
      inert={page !== current}
      className={cn(
        "absolute inset-y-0 w-full [--ra-safe-left:0px] [--ra-safe-right:0px]",
        // What is scrolled to, or focused, ends above what lies over the end of the page.
        "scroll-pb-[var(--ra-safe-bottom)]",
        swipeable && "touch-pan-y",
        slidIn === page && "ra-page-slid-in",
      )}
      style={{ left: `${side * 100}%` }}
    >
      <PageContext.Provider value={page}>{children}</PageContext.Provider>
    </ScrollArea>
  );
}
