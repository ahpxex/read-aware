import { useState } from "react";
import { PencilSimple, Trash } from "@phosphor-icons/react";
import { tagKey, type TagSummary } from "@read-aware/core";
import {
  Body,
  Button,
  Caption,
  Dialog,
  IconButton,
  InlineError,
  ScrollArea,
  TextField,
  surfaceBleedClassName,
} from "@read-aware/ui";
import { cn } from "@read-aware/ui/cn";
import { useTranslation } from "@/i18n";
import { useTagManager, type TagManagerState } from "../hooks/useTagManager";

type TagManagerDialogProps = {
  open: boolean;
  onClose: () => void;
};

/** The shelf's tag manager, reading and writing through the library domain. */
export function TagManagerDialog({ open, onClose }: TagManagerDialogProps) {
  const manager = useTagManager(open);
  return <TagManagerDialogView open={open} onClose={onClose} manager={manager} />;
}

type TagManagerDialogViewProps = TagManagerDialogProps & { manager: TagManagerState };

type RowMode = { kind: "rename"; name: string; draft: string } | { kind: "remove"; name: string } | null;

/** Where a rename lands: the tag it would merge into, if the new name is another tag's. */
export function mergeTarget(tags: readonly TagSummary[], from: string, to: string): TagSummary | null {
  const key = tagKey(to);
  if (!to.trim() || key === tagKey(from)) return null;
  return tags.find((tag) => tagKey(tag.name) === key) ?? null;
}

/**
 * Every tag on the shelf, with how many books carry it: rename one (onto an
 * existing name, which merges the two), or take it off every book.
 */
export function TagManagerDialogView({ open, onClose, manager }: TagManagerDialogViewProps) {
  const { t } = useTranslation(["shelf", "common"]);
  const [mode, setMode] = useState<RowMode>(null);

  const close = () => {
    setMode(null);
    onClose();
  };

  const row = (tag: TagSummary) => {
    const busy = manager.busy === tag.name;
    if (mode?.kind === "rename" && mode.name === tag.name) {
      const target = mergeTarget(manager.tags ?? [], tag.name, mode.draft);
      const unchanged = !mode.draft.trim() || mode.draft.trim() === tag.name;
      return (
        <form
          key={tag.name}
          className="space-y-2 py-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (unchanged || busy) return;
            void manager.rename(tag.name, mode.draft.trim()).then((done) => done && setMode(null));
          }}
        >
          <TextField
            label={t("tagManager.newName", { name: tag.name })}
            hideLabel
            autoFocus
            maxLength={64}
            value={mode.draft}
            onChange={(event) => setMode({ ...mode, draft: event.target.value })}
            helperText={target ? t("tagManager.mergeHint", { name: target.name }) : undefined}
          />
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => setMode(null)}>
              {t("actions.cancel")}
            </Button>
            <Button variant="solid" size="sm" type="submit" disabled={unchanged || busy}>
              {target ? t("tagManager.merge") : t("tagManager.rename")}
            </Button>
          </div>
        </form>
      );
    }
    if (mode?.kind === "remove" && mode.name === tag.name) {
      return (
        <div key={tag.name} className="space-y-2 py-2">
          <Body size="sm" className="text-fg">
            {t("tagManager.removeConfirm", { name: tag.name })}
          </Body>
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => setMode(null)}>
              {t("actions.cancel")}
            </Button>
            <Button
              variant="danger"
              size="sm"
              disabled={busy}
              onClick={() => void manager.remove(tag.name).then((done) => done && setMode(null))}
            >
              {t("tagManager.remove")}
            </Button>
          </div>
        </div>
      );
    }
    return (
      <div key={tag.name} className="flex items-center gap-2 py-1 pointer-coarse:gap-4 pointer-coarse:py-2">
        <Body className="min-w-0 flex-1 truncate text-sm text-fg">{tag.name}</Body>
        <Caption className="shrink-0 tabular-nums text-fg-muted">{t("books", { count: tag.bookCount })}</Caption>
        <IconButton
          label={t("tagManager.renameTag", { name: tag.name })}
          size="sm"
          disabled={mode !== null}
          icon={<PencilSimple size={15} aria-hidden="true" />}
          onClick={() => setMode({ kind: "rename", name: tag.name, draft: tag.name })}
        />
        <IconButton
          label={t("tagManager.removeTag", { name: tag.name })}
          size="sm"
          disabled={mode !== null}
          className="hover:text-danger"
          icon={<Trash size={15} aria-hidden="true" />}
          onClick={() => setMode({ kind: "remove", name: tag.name })}
        />
      </div>
    );
  };

  return (
    <Dialog
      open={open}
      onClose={close}
      title={t("tagManager.title")}
      bounded
      className="max-w-sm [--ra-surface-inset:1.5rem]"
    >
      <div className="flex min-h-0 flex-col gap-4">
        {manager.loadFailure ? (
          <InlineError
            onRetry={manager.loadFailure.retryable ? manager.retry : undefined}
            retryLabel={t("common:errorBoundary.retry")}
          >
            {t("tagManager.loadFailed")}
          </InlineError>
        ) : manager.tags?.length === 0 ? (
          <Body size="sm" className="text-fg-muted">
            {t("tagManager.empty")}
          </Body>
        ) : (
          // Bleeds to the dialog's sides so the scrollbar sits at its border.
          <ScrollArea className={cn("min-h-0 max-h-[60vh]", surfaceBleedClassName)}>
            <div className="divide-y divide-border">{(manager.tags ?? []).map(row)}</div>
          </ScrollArea>
        )}
        <div className="flex shrink-0 justify-end">
          <Button variant="ghost" size="sm" onClick={close}>
            {t("actions.close")}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
