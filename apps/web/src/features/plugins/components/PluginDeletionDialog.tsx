/**
 * The question before a plugin deletes books or marks of the reader's. The app
 * asks it, whatever page the plugin has made, and names what would go.
 */
import { useAtomValue } from "jotai";
import { Button, Caption, Dialog, ScrollArea } from "@read-aware/ui";
import { useLingering } from "@/hooks/useLingering";
import { useTranslation } from "@/i18n";
import { pluginDeletionAtom } from "../state/deletion-consent";

export function PluginDeletionDialog() {
  const { t } = useTranslation(["plugins", "shelf"]);
  const asked = useAtomValue(pluginDeletionAtom);
  // What it asked about stays readable while the dialog leaves.
  const request = useLingering(asked, 300);
  const books = request?.kind === "books";
  const count = request?.count ?? 0;
  const one = count === 1;
  const title = books ? t("shelf:removeBooks.title", { count }) : t("deletion.marksTitle", { count });
  const keep = () => asked?.answer(false);
  return (
    <Dialog open={asked !== null} onClose={keep} title={title}>
      {request && (
        <div className="space-y-4">
          <p>{t("deletion.asks", { plugin: request.plugin.name })}</p>
          <ScrollArea className="max-h-48">
            <ul className="space-y-1.5">
              {request.names.map((name, index) => (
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
            <Button variant="ghost" size="sm" onClick={keep}>
              {books ? t(one ? "shelf:removeBook.keep" : "shelf:removeBooks.keep") : t("deletion.marksKeep")}
            </Button>
            <Button variant="danger" size="sm" onClick={() => asked?.answer(true)}>
              {books ? t(one ? "shelf:removeBook.confirm" : "shelf:removeBooks.confirm") : t("deletion.marksConfirm")}
            </Button>
          </div>
        </div>
      )}
    </Dialog>
  );
}
