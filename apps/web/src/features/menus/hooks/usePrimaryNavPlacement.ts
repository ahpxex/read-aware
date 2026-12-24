import { useAtomValue } from "jotai";
import { usePhoneViewport } from "@read-aware/ui/media";
import { isMobileOS } from "@/platform/environment";
import { primaryNavPlacementAtom, type BarPlacement } from "../state/bar-placement";

/**
 * Whether this screen has a choice of where the primary navigation sits: a
 * phone does. A tablet's and a computer's stays in the header, a computer's
 * narrow window included, which is worked with a pointer.
 */
export function usePrimaryNavPlacementOffered(): boolean {
  return usePhoneViewport() && isMobileOS();
}

/** Where the primary navigation sits on this screen. */
export function usePrimaryNavPlacement(): BarPlacement {
  const offered = usePrimaryNavPlacementOffered();
  const chosen = useAtomValue(primaryNavPlacementAtom);
  return offered ? chosen : "top";
}
