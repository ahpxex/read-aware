import { readerPanels } from "@/services/reader-panels";
import { readerImageOpen } from "@/services/reader-image-open";
import { readBookImage } from "@/features/library";
import { AppError } from "@read-aware/core";
import { contributionKey, type PluginContext } from "@/features/plugins/lib/plugin-types";
import { isReaderPanelRegistered } from "@/features/plugins/state/contributions";
import { createLogger } from "@/platform/logger";
import type { PluginActorKit } from "./kit";

const log = createLogger("plugins");

/** Reader panels, focus, images and reference previews. */
export function installReaderUi(
  kit: PluginActorKit,
  ctx: PluginContext,
  reading: NonNullable<PluginActorKit["domain"]["reading"]>,
): void {
  const {
    manifest,
    lifecycle,
    currentBook,
    objectAccess,
    scopedRead,
    scopedCurrentRead,
    scopedCurrentCommand,
    operationActor,
    domain,
    track,
  } = kit;
  /** This plugin's panel by its action's id; only one that it offers now. */
  const ownPanel = (actionId: string): string => {
    const key = contributionKey(manifest.id, actionId);
    if (!isReaderPanelRegistered(key))
      throw new AppError("plugin/invalid-argument", "No reader panel of this plugin has that id");
    return key;
  };
  ctx.services.ui.reader = {
    image: {
      ...(reading.commands && domain.library
        ? {
            open: (
              query: import("@read-aware/core").BookImageQuery,
              guard?: import("@read-aware/core").ReadingSessionGuard,
            ) => {
              lifecycle.assertActive("services.ui.reader.image.open");
              return lifecycle.read("services.ui.reader.image.open", () =>
                readerImageOpen.open(
                  query,
                  (input, signal) => readBookImage(input, signal),
                  lifecycle.signal,
                  guard,
                  operationActor,
                ),
              );
            },
          }
        : {}),
    },
    snapshot: async () => {
      lifecycle.assertActive("services.ui.reader.snapshot");
      return readerPanels.snapshot();
    },
    observe: (handler) => track(() => ({ dispose: readerPanels.observe(handler, operationActor) })),
    ...(reading.commands
      ? {
          setPanel: (
            panel: import("@read-aware/core").ReaderPanel,
            open: boolean,
            guard?: import("@read-aware/core").ReadingSessionGuard,
          ) => {
            lifecycle.assertActive("services.ui.reader.setPanel");
            return readerPanels.setPanel(panel, open, lifecycle.signal, guard, operationActor);
          },
          setOwnPanel: async (
            actionId: string,
            open: boolean,
            guard?: import("@read-aware/core").ReadingSessionGuard,
          ) => {
            lifecycle.assertActive("services.ui.reader.setOwnPanel");
            return readerPanels.setPluginPanel(ownPanel(actionId), open, lifecycle.signal, guard, operationActor);
          },
        }
      : {}),
  };
  if (objectAccess.restricted) {
    const rawReader = ctx.services.ui.reader;
    if (rawReader) {
      const rawImage = rawReader.image;
      ctx.services.ui.reader = {
        image: rawImage
          ? {
              ...(rawImage.open
                ? {
                    open: (
                      query: import("@read-aware/core").BookImageQuery,
                      guard?: import("@read-aware/core").ReadingSessionGuard,
                    ) =>
                      scopedRead(
                        query.image.bookId,
                        "services.ui.reader.image.open",
                        (signal) =>
                          readerImageOpen.open(
                            query,
                            (input, readSignal) => readBookImage(input, readSignal),
                            signal,
                            guard,
                            operationActor,
                          ),
                        undefined,
                        (value) => {
                          if (value.status === "opened")
                            objectAccess.assertReturnedBook(value.snapshot.bookId, "services.ui.reader.image.open");
                        },
                      ),
                  }
                : {}),
            }
          : undefined,
        snapshot: async () => {
          const value = await scopedCurrentRead("services.ui.reader.snapshot", async () => rawReader.snapshot());
          if (value) objectAccess.assertReturnedBook(value.bookId, "services.ui.reader.snapshot");
          return value;
        },
        observe: (handler) => {
          objectAccess.assertBook(currentBook().bookId ?? "", "services.ui.reader.observe");
          return track(() =>
            rawReader.observe((value, source) => {
              try {
                if (value) objectAccess.assertReturnedBook(value.bookId, "services.ui.reader.observe");
              } catch (error) {
                log.debug("reader panels outside book grant", error);
                return;
              }
              return handler(value, source);
            }),
          );
        },
        ...(rawReader.setPanel
          ? {
              setPanel: (
                panel: import("@read-aware/core").ReaderPanel,
                open: boolean,
                guard?: import("@read-aware/core").ReadingSessionGuard,
              ) =>
                scopedCurrentCommand(
                  "services.ui.reader.setPanel",
                  (signal) => readerPanels.setPanel(panel, open, signal, guard, operationActor),
                  undefined,
                  true,
                  (value) => objectAccess.assertReturnedBook(value.snapshot.bookId, "services.ui.reader.setPanel"),
                ),
            }
          : {}),
        ...(rawReader.setOwnPanel
          ? {
              setOwnPanel: (actionId: string, open: boolean, guard?: import("@read-aware/core").ReadingSessionGuard) =>
                scopedCurrentCommand(
                  "services.ui.reader.setOwnPanel",
                  async (signal) =>
                    readerPanels.setPluginPanel(ownPanel(actionId), open, signal, guard, operationActor),
                  undefined,
                  true,
                  (value) => objectAccess.assertReturnedBook(value.snapshot.bookId, "services.ui.reader.setOwnPanel"),
                ),
            }
          : {}),
      };
    }
  }
}
