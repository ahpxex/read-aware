/** Host renderer for the declarative plugin component vocabulary. */
import { CaretLeft } from "@phosphor-icons/react";
import { useCallback, useEffect, useLayoutEffect, type ReactNode } from "react";
import {
  InlineError,
  Button,
  Dialog,
  Divider,
  Heading,
  IconButton,
  Plate,
  ScrollArea,
  SettingsGroup,
  Spinner,
  Stack,
  surfaceBleedClassName,
} from "@read-aware/ui";
import { textExtent } from "@read-aware/core";
import { cn } from "@read-aware/ui/cn";
import { usePhoneViewport } from "@read-aware/ui/media";
import { useTranslation } from "@/i18n";
import { describeError } from "@/i18n/describe-error";
import { Markdown } from "@/features/ai/components/Markdown";
import { BlockRoomContext } from "../lib/app-parts";
import { headingToolbarActions } from "../lib/plugin-actions";
import type { PluginView } from "../lib/plugin-types";
import { PLUGIN_DIALOG_WIDTH } from "../lib/plugin-view-layout";
import type { PluginViewSession } from "../lib/plugin-view-session";
import type { PluginDraftTarget } from "../lib/plugin-draft";
import { usePluginViewSession } from "../hooks/usePluginViewSession";
import { PluginFormDraftContext, PluginFormLockContext } from "../hooks/usePluginFormDraft";
import { PluginBesideContext } from "../hooks/usePluginBeside";
import { PluginPlateTitleContext, PluginSurfaceContext } from "../hooks/usePluginSurface";
import type { PluginQueryRunner, PluginResultRunner } from "./plugin-view-types";
import { PluginBlocks } from "./PluginBlockRenderer";
import { PluginBesideCard } from "./PluginBesideCard";
import { PluginSheet } from "./PluginSheet";
import { PluginActionGroup } from "./PluginActionGroup";
import { PluginControlGroup } from "./PluginControlGroup";
import { PluginDetailViewBody } from "./PluginDetailViewBody";
import { PluginFormViewBody } from "./PluginFormViewBody";
import { PluginListViewBody } from "./PluginListViewBody";
import { PluginTableViewBody } from "./PluginTableViewBody";
import { PluginTreeViewBody } from "./PluginTreeViewBody";
import { PluginImageViewBody } from "./PluginImageViewBody";
import { PluginEditorViewBody } from "./PluginEditorViewBody";
import { PluginFileDrop } from "./PluginFileDrop";

type PluginViewRendererProps = {
  /** The root view, or null while the container is still fetching it. */
  view?: PluginView | null;
  /** Nested dialogs borrow a session owned by their parent's navigation. */
  session?: PluginViewSession;
  /** Handles `{ close: true }` results (dismiss the hosting container). */
  onClose?: () => void;
  /**
   * The view's plugin stopped (disabled, updated, or the app is quitting).
   * Without it the container closes, as for `onClose`; one that remembers
   * being open keeps its place here, since the reader did not close it.
   */
  onRetired?: () => void;
  /** Reports host-owned navigation depth so page chrome can follow the view. */
  onDepthChange?: (depth: number) => void;
  /** Refetches the owning root after a modal detail closes. */
  onRequestRefresh?: () => void;
  /** Where `{ draft }` results go: the message field the view was opened from. */
  onDraft?: PluginDraftTarget;
  /** Adds host Close + detail actions in a fixed dialog footer. */
  dialogFooter?: boolean;
  /** On a phone's sheet, which is pulled down to close: no footer, and a detail's own actions follow its text. */
  sheet?: boolean;
  /**
   * Title the hosting container already shows (a dialog names its plugin).
   * A root view whose title merely repeats it renders no second heading;
   * pushed views keep their own titles next to the back control.
   */
  containerTitle?: string;
  /**
   * The container's own heading (a dialog's plugin name, a page's title),
   * shown above the root view, loading and failure alike. A view with no title
   * of its own puts its commands on this line, beside the name it acts under,
   * rather than on a row of its own. A pushed view takes the line over: the way
   * back, its title and its commands, so one name stands at the top at a time.
   */
  heading?: ReactNode;
  /** Stable identity of the hosting view; lets a timeline persist its tab. */
  viewStateKey?: string;
  /**
   * `contained` (default) scrolls the view inside its own bounded ScrollArea
   * — for dialogs and popups, whose scrollbar belongs at the container edge:
   * the region bleeds through the surface's inset (surfaceBleedClassName).
   * `flow` renders in normal flow for full-page surfaces: the page's own
   * scroll viewport does the scrolling and keeps the scrollbar at its edge.
   */
  scroll?: "contained" | "flow";
  /**
   * The host cannot store the view's form values right now (its plugin's data
   * is being updated): forms render disabled and hold edits until it can.
   */
  formsLocked?: boolean;
  /** Its container is out of sight for now: the view stays as it is, and hears of no changes. */
  paused?: boolean;
  /**
   * `plates` sets the view like the app's own settings, on the plugin's
   * settings page; `panel` fits it to a panel beside the book; `page` lets the
   * app's parts stand in it as on their own page (`PluginSurface`).
   */
  surface?: "column" | "panel" | "page" | "plates";
  className?: string;
};

/** Views made of blocks, each run of which is a plate of its own. */
const COMPOSED_VIEWS: ReadonlySet<PluginView["kind"]> = new Set(["blocks", "detail"]);

/** Views whose content is the plate's rows. */
const PLATE_ROW_VIEWS: ReadonlySet<PluginView["kind"]> = new Set(["form", "list"]);

export function PluginViewRenderer({
  view = null,
  session: provided,
  onClose,
  onRetired,
  onDepthChange,
  onRequestRefresh,
  onDraft,
  dialogFooter = false,
  sheet = false,
  containerTitle,
  heading,
  viewStateKey,
  scroll = "contained",
  formsLocked = false,
  paused = false,
  surface = "column",
  className,
}: PluginViewRendererProps) {
  const { t } = useTranslation(["plugins", "common"]);
  // What opens over a view is a sheet on a phone.
  const sheeted = usePhoneViewport();
  const {
    session,
    stack,
    renderKey,
    forms,
    error: viewError,
    liveError,
    busy,
    searchQuery,
    formsLocked: locked,
    dialog: detailDialog,
  } = usePluginViewSession(view, provided, {
    onClose,
    onRetired,
    onRefresh: onRequestRefresh,
    onDraft,
    formsLocked,
    paused,
    drawings: surface !== "plates",
  });

  useEffect(() => {
    onDepthChange?.(stack.length);
  }, [onDepthChange, stack.length]);

  const current = stack.length > 0 ? stack[stack.length - 1] : null;
  const title = current?.title && !(stack.length === 1 && current.title === containerTitle) ? current.title : undefined;
  useLayoutEffect(() => {
    session.acknowledgeRender(current);
  }, [session, current]);
  const liveFailure = liveError ? describeError(liveError, { fallback: t("viewer.liveFailed") }) : null;

  // A card beside a word is a glance: the view under it stays as it is.
  const beside = detailDialog?.beside;
  // The word is there at once, and stays where its entry comes to put it.
  const besideHeading =
    beside && detailDialog && textExtent(detailDialog.title) === "phrase" ? (
      <Heading as="h2" size="2xl">
        {detailDialog.title}
      </Heading>
    ) : undefined;
  const closeDetailDialog = () => session.closeDialog(!beside);
  const handleResult = useCallback<PluginResultRunner>(
    (run, options) => session.runFrom(renderKey, run, options),
    [session, renderKey],
  );
  const handleQuery = useCallback<PluginQueryRunner>(
    (query, run) => session.refine(renderKey, query, run),
    [session, renderKey],
  );

  // Lifted out of the view's body: the toolbar shares a line with the
  // heading (or the view's title and back control) instead of taking a row of
  // its own, and stays in place while a contained view scrolls.
  const pushed = stack.length > 1;
  const viewRow = pushed || Boolean(title);
  // A dictionary entry is headed by its word; only a dialog also says whose it is.
  const headword = current?.kind === "detail" && current.content[0]?.kind === "dictionary";
  const rootHeading = pushed || (headword && !dialogFooter) ? undefined : heading;
  // A detail's commands share the line too, where there is one and the detail
  // has no line of its own for them. Its actions stay out of a dialog's and a
  // sheet's, which have a place for them after the text.
  const ownLine = headword || (dialogFooter && Boolean(current?.kind === "detail" && current.metadata?.length));
  const detail = current?.kind === "detail" && !ownLine && (viewRow || rootHeading) ? current : null;
  const actionsAfter = dialogFooter || sheet;
  const toolbarActions = current
    ? ((actionsAfter ? undefined : detail?.actions) ?? headingToolbarActions(current))
    : [];
  const toolbarControls = detail?.controls ?? [];
  const toolbar =
    toolbarActions.length > 0 || toolbarControls.length > 0 ? (
      <Stack direction="horizontal" gap="sm" align="center" justify="end" wrap>
        {toolbarControls.length > 0 && (
          <PluginControlGroup controls={toolbarControls} busy={busy} onResult={handleResult} />
        )}
        {toolbarActions.length > 0 && (
          <PluginActionGroup
            actions={toolbarActions}
            busy={busy}
            align="end"
            display="toolbar"
            onResult={handleResult}
          />
        )}
      </Stack>
    ) : null;
  // Heading and title keep their own width (`flex-auto`, not a zero basis),
  // so on a narrow window the toolbar wraps beneath them instead of squeezing
  // the name to nothing.
  const headingLine = (trailing: ReactNode) =>
    rootHeading ? (
      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 pb-2">
        <div className="min-w-0 flex-auto">{rootHeading}</div>
        {trailing && <div className="ml-auto shrink-0">{trailing}</div>}
      </div>
    ) : null;

  if (viewError || !current) {
    return (
      <Stack gap="sm" className={cn("min-h-0", className)}>
        {headingLine(null)}
        {viewError ? (
          <InlineError>{t("viewer.invalidView")}</InlineError>
        ) : (
          <Stack align="center" justify="center" className="py-10">
            <Spinner size="sm" label={t("viewer.loading")} />
          </Stack>
        )}
      </Stack>
    );
  }

  // Composed views part themselves into plates; any other view is one plate.
  // Among the page's other groups a plate has a name; a view with a title has brought it.
  const plateTitle = surface === "plates" && !viewRow ? t("settings.options") : undefined;
  const whole = surface === "plates" && !COMPOSED_VIEWS.has(current.kind);
  const content = (
    <PluginFormDraftContext.Provider key={renderKey} value={forms}>
      <PluginBesideContext.Provider value={beside?.key ?? null}>
        <PluginFormLockContext.Provider value={locked}>
          {current.kind === "markdown" && <Markdown>{current.markdown}</Markdown>}
          {current.kind === "list" && (
            <PluginListViewBody
              view={current}
              actionsInHeader={toolbar !== null}
              busy={busy}
              onResult={handleResult}
              searchQuery={searchQuery}
              onQuery={handleQuery}
              // Only the root list owns the view's identity; pushed sub-lists get
              // no key and fall back to the default range.
              viewStateKey={stack.length === 1 ? viewStateKey : undefined}
            />
          )}
          {current.kind === "form" && <PluginFormViewBody view={current} busy={busy} onResult={handleResult} />}
          {current.kind === "table" && (
            <PluginTableViewBody
              view={current}
              busy={busy}
              onResult={handleResult}
              actionsInHeader={toolbar !== null}
            />
          )}
          {current.kind === "tree" && (
            <PluginTreeViewBody view={current} busy={busy} onResult={handleResult} actionsInHeader={toolbar !== null} />
          )}
          {current.kind === "image" && <PluginImageViewBody view={current} />}
          {current.kind === "editor" && <PluginEditorViewBody view={current} busy={busy} onResult={handleResult} />}
          {current.kind === "blocks" && (
            <PluginBlocks blocks={current.blocks} stackDepth={stack.length} busy={busy} onResult={handleResult} />
          )}
          {current.kind === "detail" && (
            <PluginDetailViewBody
              view={current}
              stackDepth={stack.length}
              busy={busy}
              onResult={handleResult}
              showControls={!detail}
              showActions={sheet || (!dialogFooter && !detail)}
              metadataPresentation={dialogFooter ? "header" : sheet ? "end" : "footer"}
              scrollBody={dialogFooter}
            />
          )}
        </PluginFormLockContext.Provider>
      </PluginBesideContext.Provider>
    </PluginFormDraftContext.Provider>
  );
  const stands = surface === "page" && current.kind !== "blocks" ? "column" : surface;
  const currentView = (
    <PluginSurfaceContext.Provider value={whole ? (PLATE_ROW_VIEWS.has(current.kind) ? "plate" : "inset") : stands}>
      {!whole ? (
        <PluginPlateTitleContext.Provider value={plateTitle}>{content}</PluginPlateTitleContext.Provider>
      ) : (
        <SettingsGroup title={plateTitle}>
          {PLATE_ROW_VIEWS.has(current.kind) ? content : <Plate.Block>{content}</Plate.Block>}
        </SettingsGroup>
      )}
    </PluginSurfaceContext.Provider>
  );
  const busyOverlay = busy ? (
    <Stack align="center" justify="center" className="absolute inset-0 bg-[var(--ra-main-surface-color)]/70">
      <Spinner size="sm" />
    </Stack>
  ) : null;

  return (
    <>
      <PluginSurfaceContext.Provider value={surface === "plates" ? "inset" : "column"}>
        <Stack gap="sm" className={cn("min-h-0", className)}>
          {headingLine(viewRow ? null : toolbar)}
          {current.fileDrop && (
            <PluginFileDrop drop={current.fileDrop} busy={busy} visible={!detailDialog} onResult={handleResult} />
          )}
          {liveFailure && (
            <InlineError
              onRetry={liveFailure.retryable ? session.retryLive : undefined}
              retryLabel={t("common:errorBoundary.retry")}
            >
              {liveFailure.body}
            </InlineError>
          )}
          {(viewRow || (toolbar && !rootHeading)) && (
            <div className={cn("flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2", pushed && "pb-2")}>
              {viewRow && (
                <Stack direction="horizontal" gap="xs" align="center" className="min-w-0 flex-auto">
                  {pushed && (
                    <IconButton
                      label={t("viewer.back")}
                      size="sm"
                      onClick={session.back}
                      // The arrow itself, not the button around it, starts where the text does.
                      className="-ml-1.5 text-fg-muted hover:text-fg"
                      icon={<CaretLeft size={16} weight="regular" aria-hidden="true" />}
                    />
                  )}
                  {title && (
                    <h2
                      className={cn(
                        "min-w-0 text-balance font-semibold text-fg [overflow-wrap:anywhere]",
                        // In the container's place it is the container's size.
                        pushed && heading ? "text-lg tracking-tight" : "text-base",
                      )}
                    >
                      {title}
                    </h2>
                  )}
                </Stack>
              )}
              {toolbar && <div className="ml-auto shrink-0">{toolbar}</div>}
            </div>
          )}

          {dialogFooter && current.kind === "detail" ? (
            // Not clipped: the detail's body bleeds to the dialog's sides, and
            // its header's menus open over the rest of the dialog.
            <div className="relative flex min-h-0 flex-1 flex-col">
              {currentView}
              {busyOverlay}
            </div>
          ) : scroll === "flow" ? (
            <div className={cn("relative", surface === "page" && "flex flex-1 flex-col")}>
              {currentView}
              {busyOverlay}
            </div>
          ) : (
            <ScrollArea
              className={cn(
                "relative min-h-0 flex-1",
                surfaceBleedClassName,
                sheet && "pb-[calc(1.5rem+var(--ra-safe-bottom))]",
              )}
            >
              {currentView}
              {busyOverlay}
            </ScrollArea>
          )}

          {dialogFooter && (
            <Stack gap="md" className="shrink-0 pt-2">
              <Divider />
              {/* The detail's own actions lead; the host's Close stays at the end. */}
              <Stack direction="horizontal" gap="sm" align="center" wrap>
                {current.kind === "detail" && current.actions && current.actions.length > 0 && (
                  <PluginActionGroup
                    actions={current.actions}
                    busy={busy}
                    display="toolbar"
                    menuSide="top"
                    onResult={handleResult}
                  />
                )}
                <Button variant="outline" size="sm" disabled={busy} onClick={session.close} className="ml-auto">
                  {t("viewer.close")}
                </Button>
              </Stack>
            </Stack>
          )}
        </Stack>
      </PluginSurfaceContext.Provider>

      {/* What opens over a page is not the page. */}
      <BlockRoomContext.Provider value={null}>
        {sheeted && (
          <PluginSheet
            openId={detailDialog?.requestId ?? null}
            label={detailDialog?.title || t("viewer.detail")}
            height={beside ? "half" : "most"}
            scrim={!beside}
            onClose={closeDetailDialog}
          >
            {detailDialog && (
              <PluginViewRenderer
                key={detailDialog.requestId}
                session={detailDialog.session}
                onClose={closeDetailDialog}
                heading={besideHeading}
                sheet
                className="min-h-0 flex-1"
              />
            )}
          </PluginSheet>
        )}
        {detailDialog && beside && !sheeted && (
          <PluginBesideCard
            key={detailDialog.requestId}
            anchor={beside}
            label={detailDialog.title}
            onClose={closeDetailDialog}
          >
            <PluginViewRenderer
              session={detailDialog.session}
              onClose={closeDetailDialog}
              heading={besideHeading}
              scroll="flow"
            />
          </PluginBesideCard>
        )}
        <Dialog
          open={detailDialog !== null && !beside && !sheeted}
          onClose={closeDetailDialog}
          aria-label={detailDialog?.title || t("viewer.detail")}
          bounded
          className={cn("w-full max-h-[min(100%,48rem)]", PLUGIN_DIALOG_WIDTH[detailDialog?.size ?? "standard"])}
        >
          {detailDialog && !beside && !sheeted && (
            <PluginViewRenderer
              key={detailDialog.requestId}
              session={detailDialog.session}
              onClose={closeDetailDialog}
              dialogFooter
              className="min-h-0 flex-1"
            />
          )}
        </Dialog>
      </BlockRoomContext.Provider>
    </>
  );
}
