import { useSyncExternalStore } from "react";
import { isScreenKeyboardOpen, subscribeScreenKeyboard } from "@/platform/screen-keyboard";

/** Whether a phone's on-screen keyboard is up. */
export function useScreenKeyboard(): boolean {
  return useSyncExternalStore(subscribeScreenKeyboard, isScreenKeyboardOpen);
}
