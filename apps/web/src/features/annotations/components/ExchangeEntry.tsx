import type { ReactNode } from "react";
import { Trash } from "@phosphor-icons/react";
import { IconButton } from "@read-aware/ui";
import { useTranslation } from "@/i18n";
import { ThreadEntry } from "./ThreadEntry";

/**
 * Something the reader said about a place in the book to talk it over, with
 * the answer: an entry of that place's thread. The conversation renders it
 * (`body`); the thread dates it and offers its deletion, once there is an
 * answer to delete.
 */
export type ThreadExchange = {
  id: string;
  askedAt: string;
  body: ReactNode;
  onDelete?: () => void;
};

export function ExchangeEntry({ exchange }: { exchange: ThreadExchange }) {
  const { t } = useTranslation("ai");
  return (
    <ThreadEntry
      id={exchange.id}
      at={exchange.askedAt}
      actions={
        exchange.onDelete && (
          <IconButton
            size="sm"
            label={t("note.deleteExchange")}
            onClick={exchange.onDelete}
            className="text-fg-subtle hover:text-danger"
            icon={<Trash size={13} />}
          />
        )
      }
    >
      {exchange.body}
    </ThreadEntry>
  );
}
