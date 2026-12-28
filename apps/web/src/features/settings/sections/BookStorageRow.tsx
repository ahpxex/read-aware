import { useState } from "react";
import { FolderOpen } from "@phosphor-icons/react";
import { Button, Dialog, IconButton, InlineError, Progress, SettingsRow, Spinner } from "@read-aware/ui";
import { formatBytes, useTranslation } from "@/i18n";
import { describeError, describeErrorCode } from "@/i18n/describe-error";
import type { BookStorage } from "@/platform/book-storage";
import { useBookStorage } from "../hooks/useBookStorage";

type BookStorageRowViewProps = {
  storage: BookStorage;
  busy: boolean;
  onChoose: () => void;
  onReturnToLibrary: () => void;
  onPause: (paused: boolean) => void;
  onGiveUp: () => void;
  onReveal: () => void;
};

/** Where book files are kept, and what is still on its way there. */
export function BookStorageRowView({
  storage: { location, moving, copiedBytes, problem },
  busy,
  onChoose,
  onReturnToLibrary,
  onPause,
  onGiveUp,
  onReveal,
}: BookStorageRowViewProps) {
  const { t } = useTranslation(["settings", "common"]);
  const [givingUp, setGivingUp] = useState(false);
  const failure = describeErrorCode(problem ?? undefined);
  const waiting = location.waitingBooks > 0;
  const left = {
    count: location.waitingBooks,
    size: formatBytes(Math.max(0, location.waitingBytes - copiedBytes)),
  };
  // The current folder being away with nothing in it is still worth saying:
  // no book can be added until it is back.
  const away = location.unreachableBooks > 0 || !location.reachable;

  const detail = (
    <div className="space-y-3">
      {waiting && (
        <div className="flex items-center gap-4">
          <Progress
            className="min-w-0 flex-1"
            size="sm"
            value={location.bytes - location.waitingBytes + copiedBytes}
            max={location.bytes}
            label={
              location.paused
                ? t("settings:dataSync.bookFiles.paused", left)
                : t("settings:dataSync.bookFiles.moving", left)
            }
          />
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => onPause(!location.paused)}>
            {location.paused ? t("settings:dataSync.bookFiles.resume") : t("settings:dataSync.bookFiles.pause")}
          </Button>
        </div>
      )}
      {waiting && !location.paused && !moving && problem && (
        <InlineError compact onRetry={() => onPause(false)} retryLabel={t("common:errorBoundary.retry")}>
          {failure?.body ?? t("settings:dataSync.bookFiles.moveFailed")}
        </InlineError>
      )}
      {away && (
        <InlineError
          compact
          action={
            location.unreachableBooks > 0 && (
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => setGivingUp(true)}>
                {t("settings:dataSync.bookFiles.giveUp")}
              </Button>
            )
          }
        >
          {location.unreachableBooks > 0
            ? t("settings:dataSync.bookFiles.unreachable", {
                count: location.unreachableBooks,
                folder: location.unreachableFolder,
              })
            : t("common:errors.bookStorageUnavailable")}
        </InlineError>
      )}
    </div>
  );

  return (
    <>
      <SettingsRow
        title={t("settings:dataSync.bookFiles.title")}
        description={
          <>
            {location.folder ? (
              <span className="block select-text break-all font-mono">{location.folder}</span>
            ) : (
              <span className="block">{t("settings:dataSync.bookFiles.inLibrary")}</span>
            )}
            {location.books > 0 && (
              <span className="block">
                {t("settings:dataSync.bookFiles.total", {
                  count: location.books,
                  size: formatBytes(location.bytes),
                })}
              </span>
            )}
          </>
        }
        control={
          <div className="flex flex-wrap items-center justify-end gap-2 pointer-coarse:gap-y-3">
            {location.folder && (
              <>
                {location.reachable && (
                  <IconButton
                    size="sm"
                    label={t("settings:dataSync.reveal")}
                    icon={<FolderOpen size={16} aria-hidden="true" />}
                    disabled={busy}
                    onClick={onReveal}
                  />
                )}
                <Button variant="ghost" size="sm" disabled={busy} onClick={onReturnToLibrary}>
                  {t("settings:dataSync.bookFiles.useLibrary")}
                </Button>
              </>
            )}
            <Button variant="outline" size="sm" disabled={busy} aria-busy={busy} onClick={onChoose}>
              {t("settings:dataSync.bookFiles.choose")}
            </Button>
          </div>
        }
        detail={waiting || away ? detail : undefined}
      />
      <Dialog open={givingUp} onClose={() => setGivingUp(false)} title={t("settings:dataSync.bookFiles.giveUpTitle")}>
        <div className="space-y-4">
          <p>{t("settings:dataSync.bookFiles.giveUpBody", { count: location.unreachableBooks })}</p>
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => setGivingUp(false)}>
              {t("settings:dataSync.deleteAll.cancel")}
            </Button>
            <Button
              variant="danger"
              size="sm"
              disabled={busy}
              onClick={() => {
                setGivingUp(false);
                onGiveUp();
              }}
            >
              {t("settings:dataSync.bookFiles.giveUp")}
            </Button>
          </div>
        </div>
      </Dialog>
    </>
  );
}

export function BookStorageRow() {
  const { t } = useTranslation(["settings", "common"]);
  const { state, busy, retry, choose, returnToLibrary, pause, giveUp, reveal } = useBookStorage();
  if (state.status === "ready")
    return (
      <BookStorageRowView
        storage={state.storage}
        busy={busy}
        onChoose={() => void choose()}
        onReturnToLibrary={() => void returnToLibrary()}
        onPause={(paused) => void pause(paused)}
        onGiveUp={() => void giveUp()}
        onReveal={() => void reveal()}
      />
    );
  const failure =
    state.status === "failed"
      ? describeError(state.error, { fallback: t("settings:dataSync.bookFiles.loadFailed") })
      : null;
  return (
    <SettingsRow
      title={t("settings:dataSync.bookFiles.title")}
      description={
        failure ? (
          <InlineError
            compact
            onRetry={failure.retryable ? retry : undefined}
            retryLabel={t("common:errorBoundary.retry")}
          >
            {failure.body}
          </InlineError>
        ) : (
          <Spinner size="sm" />
        )
      }
    />
  );
}
