import { Button, InlineError, SettingsRow } from "@read-aware/ui";
import { useTranslation } from "@/i18n";
import { describeError } from "@/i18n/describe-error";
import { useCommandLineTool } from "../hooks/useCommandLineTool";

/** Installs `ra`, which ships inside the app. Absent where this build carries none. */
export function CommandLineToolRow() {
  const { t } = useTranslation(["settings", "common"]);
  const { supported, state, busy, refresh, install, remove } = useCommandLineTool();
  if (!supported || state.status === "loading") return null;
  const title = t("settings:general.desktopIntegration.commandLineTool.title");
  if (state.status === "failed") {
    const failure = describeError(state.error);
    return (
      <SettingsRow
        title={title}
        description={
          <InlineError
            compact
            onRetry={failure.retryable ? () => void refresh() : undefined}
            retryLabel={t("common:errorBoundary.retry")}
          >
            {failure.body}
          </InlineError>
        }
      />
    );
  }
  const { tool } = state;
  if (tool.state === "unavailable") return null;
  const installed = tool.state === "installed";
  return (
    <SettingsRow
      title={title}
      hint={installed ? undefined : t("settings:general.desktopIntegration.commandLineTool.description")}
      description={
        !installed
          ? undefined
          : tool.onPath
            ? t("settings:general.desktopIntegration.commandLineTool.installed")
            : t("settings:general.desktopIntegration.commandLineTool.notOnPath", { directory: tool.directory ?? "" })
      }
      control={
        <Button
          variant="outline"
          size="sm"
          disabled={busy}
          aria-busy={busy}
          onClick={() =>
            void (installed
              ? remove(t("settings:general.desktopIntegration.commandLineTool.removePrompt"))
              : install(t("settings:general.desktopIntegration.commandLineTool.installPrompt")))
          }
        >
          {t(
            installed
              ? "settings:general.desktopIntegration.commandLineTool.remove"
              : "settings:general.desktopIntegration.commandLineTool.install",
          )}
        </Button>
      }
    />
  );
}
