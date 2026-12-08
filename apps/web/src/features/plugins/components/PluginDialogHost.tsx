/**
 * The one modal container for plugin views opened by selection actions and
 * palette commands. The dialog title names the owning plugin (provenance stays
 * visible) and carries a list's, table's or tree's toolbar on its line; the
 * view's own title renders inside unless it only repeats it. Its
 * width follows the root view's kind (pluginViewSize), and its height hugs the
 * content up to the window, with longer views scrolling inside.
 *
 * A failed contribution renders an in-place error state (localized from the
 * failure's stable code, with retry — and a settings link when the fix lives
 * there, e.g. AI not configured) instead of closing into a corner toast.
 *
 * A lookup-role action's dialog also offers the system dictionary on its
 * heading line (lib/lookup-source), while it loads, fails or answers: failing
 * is when that matters most, e.g. before AI is set up.
 */
import { BookOpenText } from "@phosphor-icons/react";
import { useAtom, useSetAtom } from "jotai";
import { Button, Dialog, DialogTitle, InlineError, Stack } from "@read-aware/ui";
import { cn } from "@read-aware/ui/cn";
import { describeErrorCode, useTranslation } from "../../../i18n";
import { settingsOpenAtom, settingsSectionRequestAtom } from "../../../state/ui";
import { PLUGIN_DIALOG_WIDTH, pluginViewSize } from "../lib/plugin-view-layout";
import { contributionText } from "../../../i18n/plugin-text";
import { pluginDialogAtom } from "../state/plugin-store";
import { PluginViewRenderer } from "./PluginViewRenderer";

export function PluginDialogHost() {
  const [request, setRequest] = useAtom(pluginDialogAtom);
  const { t } = useTranslation(["plugins", "common"]);
  const setSettingsOpen = useSetAtom(settingsOpenAtom);
  const setSettingsSection = useSetAtom(settingsSectionRequestAtom);
  const close = () => setRequest((current) => (current?.requestId === request?.requestId ? null : current));
  const described = request?.failure ? describeErrorCode(request.failure.code) : null;
  // The title is rendered with the body so the view's toolbar can share its line.
  const pluginName = request ? contributionText(request.pluginName) : undefined;
  const lookup = request?.lookup;
  const title = <DialogTitle>{pluginName}</DialogTitle>;
  const heading = lookup ? (
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
      {title}
      <Button
        variant="ghost"
        size="sm"
        className="-mr-2 px-2"
        onClick={() => {
          close();
          lookup.openSystem();
        }}
      >
        <BookOpenText size={15} aria-hidden="true" />
        {t("plugins:lookup.useSystemDictionary")}
      </Button>
    </div>
  ) : (
    title
  );
  return (
    <Dialog
      open={request !== null}
      onClose={close}
      aria-label={pluginName}
      bounded
      className={cn(
        "w-full max-h-[min(100%,48rem)]",
        PLUGIN_DIALOG_WIDTH[request?.failure ? "compact" : pluginViewSize(request?.view)],
      )}
    >
      {request?.failure ? (
        <Stack gap="md">
          {heading}
          <InlineError
            onRetry={request.failure.retry}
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
                  className="h-auto p-0 align-baseline text-xs underline underline-offset-2"
                >
                  {t("common:actions.openSettings")}
                </Button>
              ) : undefined
            }
          >
            {described?.body ?? t("plugins:runtime.actionFailed")}
          </InlineError>
        </Stack>
      ) : (
        request && (
          <PluginViewRenderer
            key={request.requestId}
            view={request.view}
            onClose={close}
            dialogFooter
            containerTitle={pluginName}
            heading={heading}
            viewStateKey={request.pluginId}
            className="min-h-0 flex-1"
          />
        )
      )}
    </Dialog>
  );
}
