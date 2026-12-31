/**
 * The one modal container for plugin views opened by selection actions and
 * palette commands. The dialog title names the owning plugin (provenance stays
 * visible), or the action where it goes by another name over a passage, and carries a list's, table's or tree's toolbar on its line; the
 * view's own title renders inside unless it only repeats it. Its
 * width follows the root view's kind (pluginViewSize), and its height hugs the
 * content up to the window, with longer views scrolling inside. On a phone it
 * is a sheet from the bottom edge instead.
 *
 * A failed contribution renders an in-place error state (localized from the
 * failure's stable code, with a retry when retrying can work — and a settings
 * link when the fix lives there, e.g. AI not configured) instead of closing
 * into a corner toast.
 */
import { useAtom, useSetAtom } from "jotai";
import { Button, Dialog, DialogTitle, InlineError, Stack } from "@read-aware/ui";
import { cn } from "@read-aware/ui/cn";
import { usePhoneViewport } from "@read-aware/ui/media";
import { describeErrorCode, useTranslation } from "@/i18n";
import { settingsOpenAtom, settingsSectionRequestAtom } from "@/state/ui";
import { PLUGIN_DIALOG_WIDTH, pluginSheetHeight, pluginViewSize } from "../lib/plugin-view-layout";
import { contributionText } from "@/i18n/plugin-text";
import { pluginDialogAtom } from "../state/plugin-dialog";
import { PluginSheet } from "./PluginSheet";
import { PluginViewRenderer } from "./PluginViewRenderer";

export function PluginDialogHost() {
  const [request, setRequest] = useAtom(pluginDialogAtom);
  const phone = usePhoneViewport();
  const { t } = useTranslation(["plugins", "common"]);
  const setSettingsOpen = useSetAtom(settingsOpenAtom);
  const setSettingsSection = useSetAtom(settingsSectionRequestAtom);
  const close = () => setRequest((current) => (current?.requestId === request?.requestId ? null : current));
  const described = request?.failure ? describeErrorCode(request.failure.code) : null;
  // The title is rendered with the body so the view's toolbar can share its line.
  const title = request ? contributionText(request.title ?? request.pluginName) : undefined;
  const heading = <DialogTitle>{title}</DialogTitle>;
  const failure = request?.failure && (
    <Stack gap="md">
      {heading}
      <InlineError
        onRetry={described?.retryable ? request.failure.retry : undefined}
        retryLabel={t("common:errorBoundary.retry")}
        action={
          described?.action === "open-ai-settings" ? (
            <Button
              variant="link"
              onClick={() => {
                close();
                setSettingsSection("ai");
                setSettingsOpen(true);
              }}
              className="h-auto p-0 align-baseline text-caption underline underline-offset-2"
            >
              {t("common:actions.openSettings")}
            </Button>
          ) : undefined
        }
      >
        {described?.body ?? t("plugins:runtime.actionFailed")}
      </InlineError>
    </Stack>
  );
  if (phone) {
    return (
      <PluginSheet
        openId={request?.requestId ?? null}
        label={title ?? ""}
        height={failure ? "content" : pluginSheetHeight(request?.view)}
        onClose={close}
      >
        {failure ? (
          <div className="pb-[calc(1.5rem+var(--ra-safe-bottom))]">{failure}</div>
        ) : (
          request && (
            <PluginViewRenderer
              key={request.requestId}
              view={request.view}
              onClose={close}
              onDraft={request.draft}
              sheet
              containerTitle={title}
              // An entry on its way will be headed by its word.
              heading={request.view || request.title ? heading : undefined}
              viewStateKey={request.pluginId}
              className="min-h-0 flex-1"
            />
          )
        )}
      </PluginSheet>
    );
  }
  return (
    <Dialog
      open={request !== null}
      onClose={close}
      aria-label={title}
      bounded
      className={cn(
        "w-full max-h-[min(100%,48rem)]",
        PLUGIN_DIALOG_WIDTH[request?.failure ? "compact" : pluginViewSize(request?.view)],
      )}
    >
      {failure
        ? failure
        : request && (
            <PluginViewRenderer
              key={request.requestId}
              view={request.view}
              onClose={close}
              onDraft={request.draft}
              dialogFooter
              containerTitle={title}
              heading={heading}
              viewStateKey={request.pluginId}
              className="min-h-0 flex-1"
            />
          )}
    </Dialog>
  );
}
