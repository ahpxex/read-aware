import { useCallback, useEffect, useRef, useState } from "react";
import type { DrawnFigure } from "@read-aware/core";
import { useToast } from "@read-aware/ui";
import { describeError, useTranslation } from "@/i18n";
import { copyPng } from "@/platform/copy-png";
import { createLogger } from "@/platform/logger";
import type { Layout } from "../lib/figure";
import { figurePicture, paletteOf } from "../lib/figure/paint";

const log = createLogger("chat-figure");
const COPIED_MS = 1500;

/** As wide as reads well on the screen it opens on; a narrow panel's figure gets more room there. */
const pictureLayout = (layout: Layout, room: number): Layout => ({
  ...layout,
  width: Math.max(280, Math.min(Math.max(layout.width, 640), room)),
});

/** A drawn figure as a picture: opened in the viewer, or put on the clipboard. */
export function useFigurePicture(
  figure: DrawnFigure,
  { frame, layout, family }: { frame: HTMLElement | null; layout: Layout; family: string },
) {
  const { t } = useTranslation("ai");
  const { toast } = useToast();
  const [viewerUrl, setViewerUrl] = useState<string>();
  const [copied, setCopied] = useState(false);
  const openRef = useRef<HTMLButtonElement>(null);
  const copiedTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(copiedTimer.current), []);
  useEffect(() => {
    if (viewerUrl) return () => URL.revokeObjectURL(viewerUrl);
  }, [viewerUrl]);

  const picture = useCallback(
    async (room: number) => {
      if (!frame) throw new Error("the figure is not on the page");
      return figurePicture(figure, pictureLayout(layout, room), paletteOf(frame), family);
    },
    [figure, frame, layout, family],
  );
  const failed = useCallback(
    (title: string, error: unknown) => {
      log.warn("Could not make a picture of a figure", error);
      toast({ variant: "destructive", title, description: describeError(error).body });
    },
    [toast],
  );
  const open = async () => {
    try {
      setViewerUrl(URL.createObjectURL(await picture(window.innerWidth - 96)));
    } catch (error) {
      failed(t("chat.figures.enlargeFailed"), error);
    }
  };
  const close = useCallback(() => {
    setViewerUrl(undefined);
    openRef.current?.focus({ preventScroll: true });
  }, []);
  const copy = async () => {
    try {
      await copyPng(
        () => picture(Infinity),
        (error) => log.warn("Could not remove a copied figure's file", error),
      );
      setCopied(true);
      window.clearTimeout(copiedTimer.current);
      copiedTimer.current = window.setTimeout(() => setCopied(false), COPIED_MS);
    } catch (error) {
      failed(t("chat.figures.copyFailed"), error);
    }
  };
  return { open, openRef, close, viewerUrl, copy, copied };
}
