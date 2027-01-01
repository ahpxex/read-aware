import type { ReaderPort } from "@read-aware/agent";
import { createReadingDomain } from "@/domain/reading";
import { readingRuntime } from "@/domain/reading-runtime";

/** The model and plugins consume the same host-owned reading controller. */
export function createReaderPort(): ReaderPort {
  const { queries, commands } = createReadingDomain("agent");
  return {
    getSession: queries.session,
    openBook: commands.openBook,
    goTo: commands.goTo,
    back: commands.back,
    forward: commands.forward,
    step: commands.step,
    reload: commands.reload,
    close: commands.close,
    configureMode: commands.configureMode,
    returnToMode: commands.returnToMode,
    stepMode: commands.stepMode,
    controlPlayback: commands.controlPlayback,
    toolContext: () => {
      const session = readingRuntime.snapshot();
      return {
        bookId: session.bookId,
        session: !!session.sessionId,
        ready: session.status === "ready",
        modes: session.mode.availableModes.length > 0 || session.mode.requestedActive,
        playback: session.playback.status !== "unavailable",
      };
    },
  };
}
