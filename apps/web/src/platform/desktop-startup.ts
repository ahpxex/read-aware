import { AppError, ERR_DESKTOP_ONLY } from "@read-aware/core";
import { isMobileOS, isTauri } from "./environment";
import { invoke } from "./ipc";

/** Mutation belongs to the native KV transaction, never a post-save effect. */
export const desktopStartup = {
  supported: () => isTauri() && !isMobileOS(),
  async read(): Promise<boolean> {
    if (!desktopStartup.supported()) throw new AppError(ERR_DESKTOP_ONLY, "Startup registration requires desktop");
    // The command answers a bool or fails coded (the IPC contract); the
    // webview ships inside the same binary, so no other native build answers.
    return invoke<boolean>("desktop_startup_enabled");
  },
};
