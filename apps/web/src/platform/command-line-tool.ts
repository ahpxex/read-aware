import { isMobileOS, isTauri } from "./environment";
import { invoke } from "./ipc";

/** `ra`, the command that ships inside the desktop app (src-tauri `command_line_tool`). */
export interface CommandLineToolStatus {
  /** `unavailable`: this build carries none (a development build). */
  state: "unavailable" | "absent" | "installed";
  /** The folder it is in once installed. */
  directory: string | null;
  /** Whether a terminal looks there. */
  onPath: boolean;
}

/** `prompt` is what macOS says when it asks for an administrator; declining it leaves the status as it was. */
export const commandLineTool = {
  supported: () => isTauri() && !isMobileOS(),
  read: () => invoke<CommandLineToolStatus>("command_line_tool_status"),
  install: (prompt: string) => invoke<CommandLineToolStatus>("command_line_tool_install", { prompt }),
  remove: (prompt: string) => invoke<CommandLineToolStatus>("command_line_tool_remove", { prompt }),
};
