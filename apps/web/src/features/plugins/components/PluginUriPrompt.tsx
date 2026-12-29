import { Button, Dialog, ScrollArea } from "@read-aware/ui";
import { useTranslation } from "@/i18n";
import { usePluginUriPrompt } from "../hooks/usePluginUriPrompt";
import { contributionText } from "@/i18n/plugin-text";

export function PluginUriPrompt() {
  const { t } = useTranslation("plugins");
  const { prompt, visible, enabled, close, open } = usePluginUriPrompt();
  return (
    <Dialog
      open={visible}
      onClose={close}
      title={t("uri.title", {
        name: prompt?.handler ? contributionText(prompt.handler.pluginName) : (prompt?.link.pluginId ?? ""),
      })}
      className="w-full max-w-md"
    >
      {prompt && (
        <div className="flex min-w-0 flex-col gap-3">
          <p className="text-sm text-fg-muted">{t(enabled ? "uri.description" : "uri.unavailable")}</p>
          <ScrollArea
            className="max-h-40 break-all rounded-control border border-border p-2 font-mono text-caption"
            dir="ltr"
          >
            {prompt.link.url}
          </ScrollArea>
          <div className="flex flex-wrap justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={close}>
              {t("uri.cancel")}
            </Button>
            <Button size="sm" disabled={!enabled} onClick={open}>
              {t("uri.open")}
            </Button>
          </div>
        </div>
      )}
    </Dialog>
  );
}
