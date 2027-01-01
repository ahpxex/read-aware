/**
 * The question before a plugin deletes books or marks of the reader's. The app
 * asks it, whatever page the plugin has made, and names what would go.
 */
import { useEffect, useState } from "react";
import { useAtomValue } from "jotai";
import { Button, Caption, Dialog, ScrollArea } from "@read-aware/ui";
import { useLingering } from "@/hooks/useLingering";
import { useTranslation } from "@/i18n";
import { answerDeletion, pluginDeletionAtom } from "../state/deletion-consent";

/** How long a question is up before it can be agreed to: a second press of the one before is not an answer to it. */
const READ_FIRST_MS = 500;

export function PluginDeletionDialog() {
  const { t } = useTranslation(["plugins", "shelf"]);
  const asked = useAtomValue(pluginDeletionAtom);
  // What it asked about stays readable while the dialog leaves.
  const question = useLingering(asked, 300);
  const id = asked?.id;
  const [read, setRead] = useState<number>();
  useEffect(() => {
    if (id === undefined) return;
    const timer = setTimeout(() => setRead(id), READ_FIRST_MS);
    return () => clearTimeout(timer);
  }, [id]);
  const books = question?.kind === "books";
  const names = question?.asks.flatMap((ask) => ask.names) ?? [];
  const count = names.length;
  const one = count === 1;
  const title = books ? t("shelf:removeBooks.title", { count }) : t("deletion.marksTitle", { count });
  const answer = (approved: boolean) => id !== undefined && answerDeletion(id, approved);
  return (
    <Dialog open={asked !== null} onClose={() => answer(false)} title={title}>
      {question && (
        <div key={question.id} className="space-y-4">
          <p>{t("deletion.asks", { plugin: question.plugin.name })}</p>
          <ScrollArea className="max-h-48">
            <ul className="space-y-1.5">
              {names.map((name, index) => (
                // Two books can have the same title.
                <li key={`${index} ${name}`} className="line-clamp-2 text-fg">
                  {name}
                </li>
              ))}
            </ul>
          </ScrollArea>
          <Caption as="p">
            {books ? t(one ? "shelf:removeBooks.bodySingle" : "shelf:removeBooks.bodyMany") : t("deletion.marksBody")}
          </Caption>
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => answer(false)}>
              {books ? t(one ? "shelf:removeBook.keep" : "shelf:removeBooks.keep") : t("deletion.marksKeep")}
            </Button>
            <Button variant="danger" size="sm" disabled={read !== id} onClick={() => answer(true)}>
              {books ? t(one ? "shelf:removeBook.confirm" : "shelf:removeBooks.confirm") : t("deletion.marksConfirm")}
            </Button>
          </div>
        </div>
      )}
    </Dialog>
  );
}
