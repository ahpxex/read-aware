import { useCallback, useEffect, useRef, useState } from "react";
import { AppError, toError } from "@read-aware/core";
import { createLogger } from "@/platform/logger";
import { cachedWebImage } from "../lib/web-image-cache";

const log = createLogger("chat-image");

/** Bytes that arrived but are no image: loading them again cannot help. */
const undecodable = () => new AppError("ai/invalid-image", "The image's bytes could not be decoded");

/**
 * An image shown from its cache or source: its preview, the original once the
 * viewer opens, and, when it cannot be shown, why (`failure`, for
 * `describeError`) and a way to load it again (`retry`), so a passing failure
 * is not taken for an image that is gone.
 */
export function useWebImage(url: string, thumbnailUrl = url, load = cachedWebImage) {
  const [state, setState] = useState<{ source: string; url?: string; failure?: Error }>({ source: url });
  const [attempt, setAttempt] = useState(0);
  const [openedSource, setOpenedSource] = useState<string | null>(null);
  const [original, setOriginal] = useState<{ source: string; url: string } | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const closeViewer = useCallback(() => {
    setOpenedSource(null);
    triggerRef.current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    let objectUrl: string | undefined;
    setState({ source: url });
    void load(thumbnailUrl, controller.signal)
      .catch((error) => {
        if (controller.signal.aborted || thumbnailUrl === url) throw error;
        return load(url, controller.signal);
      })
      .then((blob) => {
        if (controller.signal.aborted) return;
        objectUrl = URL.createObjectURL(blob);
        setState({ source: url, url: objectUrl });
      })
      .catch((error) => {
        if (controller.signal.aborted) return;
        log.warn("Could not load retrieved image", error);
        setState({ source: url, failure: toError(error) });
      });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [url, thumbnailUrl, load, attempt]);
  useEffect(() => {
    if (openedSource !== url || thumbnailUrl === url) return;
    const controller = new AbortController();
    let objectUrl: string | undefined;
    void load(url, controller.signal)
      .then(async (blob) => {
        if (controller.signal.aborted) return;
        objectUrl = URL.createObjectURL(blob);
        // Keep the preview visible if the original's bytes cannot be decoded.
        const image = new Image();
        image.src = objectUrl;
        await image.decode();
        if (!controller.signal.aborted) setOriginal({ source: url, url: objectUrl });
      })
      .catch((error) => {
        if (!controller.signal.aborted) log.warn("Original image unavailable; retaining preview", error);
      });
    return () => {
      controller.abort();
      setOriginal(null);
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [openedSource, url, thumbnailUrl, load]);
  const current: typeof state = state.source === url ? state : { source: url };
  return {
    ...current,
    failed: current.failure !== undefined,
    retry: () => setAttempt((count) => count + 1),
    triggerRef,
    openViewer: () => setOpenedSource(url),
    closeViewer,
    viewerUrl:
      openedSource === url && state.source === url && state.failure === undefined
        ? original?.source === url
          ? original.url
          : state.url
        : undefined,
    failedImage: () => {
      log.warn("Retrieved image could not be decoded");
      setState({ source: url, failure: undecodable() });
    },
  };
}
