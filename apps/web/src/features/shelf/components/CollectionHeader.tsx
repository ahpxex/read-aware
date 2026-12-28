import { useState } from "react";
import { PencilSimple, Trash } from "@phosphor-icons/react";
import { Body, Button, Dialog, Heading, IconButton, TextField, Tooltip, useEscapeLayer } from "@read-aware/ui";
import { Trans, useTranslation } from "@/i18n";
import type { Collection } from "@/features/library/lib/library-types";
import { PluginContextMenu } from "@/features/plugins/components/PluginContextMenu";

type CollectionHeaderProps = {
  collection: Collection;
  count: number;
  /** The app header already says which collection this is: only its count and its actions stand here. */
  nameInHeader?: boolean;
  onRename: (name: string) => void;
  onDelete: () => void;
};

/**
 * Header for a single collection view: the collection name (renamed inline), the
 * book count, and a delete action. Back to the shelf lives in the app header.
 * Mount with a `key` of the collection id so the inline draft resets per group.
 */
export function CollectionHeader({
  collection,
  count,
  nameInHeader = false,
  onRename,
  onDelete,
}: CollectionHeaderProps) {
  const { t } = useTranslation("shelf");
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(collection.name);
  const [deleteOpen, setDeleteOpen] = useState(false);

  function commit() {
    const next = draft.trim();
    if (next && next !== collection.name) onRename(next);
    setEditing(false);
  }

  // Escape gives up the new name; it does not also leave the collection.
  useEscapeLayer(editing, () => {
    setDraft(collection.name);
    setEditing(false);
  });

  // At the end of the row their tooltips would reach past the page, which could then scroll sideways.
  const tooltipAlign = nameInHeader ? "end" : undefined;
  const countLine = <Body className="text-sm tabular-nums text-fg-muted">{t("books", { count })}</Body>;

  return (
    <div className={nameInHeader ? "mb-4" : "mb-8"}>
      <div className="flex items-center gap-2">
        {editing ? (
          <TextField
            label={t("collection.nameLabel")}
            hideLabel
            textSize="display"
            autoFocus
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onBlur={commit}
            onKeyDown={(event) => {
              if (event.key === "Enter") commit();
            }}
            className="min-w-0 flex-1"
          />
        ) : nameInHeader ? (
          <div className="min-w-0 flex-1">{countLine}</div>
        ) : (
          <Heading size="2xl" className="min-w-0 truncate">
            {collection.name}
          </Heading>
        )}
        {!editing && (
          <Tooltip content={t("collection.rename")} side="bottom" align={tooltipAlign}>
            <IconButton
              label={t("collection.renameAction")}
              size="sm"
              onClick={() => {
                setDraft(collection.name);
                setEditing(true);
              }}
              icon={<PencilSimple size={16} weight="regular" aria-hidden="true" />}
            />
          </Tooltip>
        )}
        <Tooltip content={t("collection.deleteTooltip")} side="bottom" align={tooltipAlign}>
          <IconButton
            label={t("collection.deleteAction")}
            size="sm"
            className="hover:text-danger"
            onClick={() => setDeleteOpen(true)}
            icon={<Trash size={16} weight="regular" aria-hidden="true" />}
          />
        </Tooltip>
        <PluginContextMenu input={{ surface: "collection", collection }} />
      </div>

      {!nameInHeader && <div className="mt-1">{countLine}</div>}

      <Dialog open={deleteOpen} onClose={() => setDeleteOpen(false)} title={t("collection.deleteTitle")}>
        <div className="space-y-4">
          <p>
            <Trans
              ns="shelf"
              i18nKey="collection.deleteBody"
              values={{ name: collection.name }}
              components={{ strong: <strong /> }}
            />
          </p>
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => setDeleteOpen(false)}>
              {t("actions.cancel")}
            </Button>
            <Button
              variant="danger"
              size="sm"
              onClick={() => {
                setDeleteOpen(false);
                onDelete();
              }}
            >
              {t("actions.delete")}
            </Button>
          </div>
        </div>
      </Dialog>
    </div>
  );
}
