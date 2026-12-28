/**
 * The question behind `requestAIConsent`: which service gets the reader's
 * text, what goes with it, and how. Mounted once in App. Closing it is a no.
 */
import { useState } from "react";
import { useAtomValue } from "jotai";
import { Button, Dialog } from "@read-aware/ui";
import { useTranslation } from "@/i18n";
import { useExternalLink } from "@/hooks/useExternalLink";
import { siteBaseUrl } from "@/platform/site-url";
import { aiConsentRequestAtom, type AIRecipient } from "../lib/ai-consent";

export function AIConsentDialog() {
  const request = useAtomValue(aiConsentRequestAtom);
  const [shown, setShown] = useState<AIRecipient | null>(null);
  // The words stay while the dialog leaves.
  if (request && request.recipient !== shown) setShown(request.recipient);
  return (
    <AIConsentDialogView
      open={request !== null}
      recipient={request?.recipient ?? shown}
      onAnswer={(allowed) => request?.answer(allowed)}
    />
  );
}

type AIConsentDialogViewProps = {
  open: boolean;
  recipient: AIRecipient | null;
  onAnswer: (allowed: boolean) => void;
};

export function AIConsentDialogView({ open, recipient, onAnswer }: AIConsentDialogViewProps) {
  const { t } = useTranslation("ai");
  const openLink = useExternalLink();
  const service = recipient?.service ?? "";
  return (
    <Dialog open={open} onClose={() => onAnswer(false)} title={t("consent.title", { service })} bounded>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto text-sm leading-relaxed text-fg">
        <p>{t("consent.what", { service })}</p>
        <p>{t(recipient?.viaReadAware ? "consent.viaReadAware" : "consent.direct")}</p>
        <p className="text-fg-muted">{t("consent.background")}</p>
        <a
          className="inline-block text-fg-muted underline underline-offset-4 hover:text-fg"
          href={`${siteBaseUrl()}/privacy`}
          onClick={openLink}
          target="_blank"
          rel="noreferrer"
        >
          {t("consent.privacy")}
        </a>
      </div>
      <div className="mt-5 flex flex-wrap justify-end gap-2">
        <Button variant="outline" size="sm" onClick={() => onAnswer(false)}>
          {t("consent.decline")}
        </Button>
        <Button size="sm" onClick={() => onAnswer(true)}>
          {t("consent.allow")}
        </Button>
      </div>
    </Dialog>
  );
}
