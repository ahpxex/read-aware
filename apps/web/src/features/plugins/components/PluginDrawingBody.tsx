import { InlineError, Spinner } from "@read-aware/ui";
import { cn } from "@read-aware/ui/cn";
import { useTranslation } from "@/i18n";
import { usePluginDrawing } from "../hooks/usePluginDrawing";
import type { PluginDrawing } from "../lib/plugin-types";
import type { PluginResultRunner } from "./plugin-view-types";

/** What the plugin draws itself, closed off in a frame (`drawing` blocks). */
export function PluginDrawingBody({
  view,
  onResult,
  patience,
}: {
  view: PluginDrawing;
  onResult: PluginResultRunner;
  /** How long its page may take to say it is there, in ms. */
  patience?: number;
}) {
  const { t } = useTranslation(["plugins", "common"]);
  const { frame, key, src, ready, failed, refused, height, retry } = usePluginDrawing(view, onResult, patience);
  if (failed || refused)
    return (
      <InlineError onRetry={src && !refused ? retry : undefined} retryLabel={t("common:errorBoundary.retry")}>
        {t("viewer.drawingFailed")}
      </InlineError>
    );
  return (
    <div className="relative min-h-10 w-full" style={{ height: height ?? undefined }} aria-busy={!ready}>
      <iframe
        key={key}
        ref={frame}
        src={src}
        title={view.title}
        sandbox="allow-scripts"
        // No camera, location or other device of the reader's.
        allow=""
        referrerPolicy="no-referrer"
        // Its type size is the one the page is given: that of the text around it.
        className={cn("block size-full border-0 bg-transparent text-sm", !ready && "invisible")}
      />
      {!ready && (
        <div className="absolute inset-0 grid place-items-center">
          <Spinner size="sm" label={t("viewer.loading")} />
        </div>
      )}
    </div>
  );
}
