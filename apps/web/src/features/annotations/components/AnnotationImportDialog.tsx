/**
 * The annotation import's dialog: which files to choose, then each book found
 * in them with the library book it goes into (matched where certain, chosen
 * by the user otherwise), then the import's progress and what came of it.
 * Pure presentation; the flow is `useAnnotationImport`.
 */
import type { ReactNode } from "react";
import { Body, Button, Dialog, Progress, ScrollArea, SearchSelect, surfaceBleedClassName } from "@read-aware/ui";
import { cn } from "@read-aware/ui/cn";
import { describeErrorCode, useTranslation } from "@/i18n";
import type { ImportSkips } from "../lib/import/imported-annotations";
import type { AnnotationImportState, ImportReport, ImportRow } from "../hooks/useAnnotationImport";

export type AnnotationImportDialogProps = {
  state: AnnotationImportState;
  shelfOptions: ReadonlyArray<{ value: string; label: string; description?: string }>;
  onClose: () => void;
  onChoose: () => void;
  onTarget: (key: string, bookId: string | null) => void;
  onStart: () => void;
};

export function AnnotationImportDialog({
  state,
  shelfOptions,
  onClose,
  onChoose,
  onTarget,
  onStart,
}: AnnotationImportDialogProps) {
  const { t } = useTranslation("reader");
  return (
    <Dialog
      open={state.step !== "closed"}
      onClose={onClose}
      title={t("marks.import.title")}
      bounded
      className="max-w-xl"
    >
      {state.step === "choose" && (
        <>
          <p className="mt-2">{t("marks.import.intro")}</p>
          <Actions>
            <Button variant="ghost" onClick={onClose}>
              {t("marks.import.cancel")}
            </Button>
            <Button onClick={onChoose}>{t("marks.import.choose")}</Button>
          </Actions>
        </>
      )}
      {state.step === "reading" && <Progress className="mt-6" value={null} label={t("marks.import.reading")} />}
      {state.step === "review" && (
        <Review state={state} shelfOptions={shelfOptions} onClose={onClose} onTarget={onTarget} onStart={onStart} />
      )}
      {state.step === "importing" && (
        <>
          <Progress
            className="mt-6"
            value={state.total ? state.done : null}
            max={state.total || 1}
            label={t("marks.import.importing")}
          />
          <p className="mt-2 text-caption tabular-nums text-fg-muted">
            {t("marks.import.progress", { done: state.done, total: state.total })}
          </p>
          <Actions>
            <Button variant="ghost" onClick={onClose}>
              {t("marks.import.cancel")}
            </Button>
          </Actions>
        </>
      )}
      {state.step === "done" && (
        <>
          <Outcome report={state.report} />
          <Skips skipped={state.skipped} />
          <Actions>
            <Button onClick={onClose}>{t("marks.import.close")}</Button>
          </Actions>
        </>
      )}
    </Dialog>
  );
}

function Review({
  state,
  shelfOptions,
  onClose,
  onTarget,
  onStart,
}: {
  state: { rows: ImportRow[]; skipped: ImportSkips };
  shelfOptions: AnnotationImportDialogProps["shelfOptions"];
  onClose: () => void;
  onTarget: (key: string, bookId: string | null) => void;
  onStart: () => void;
}) {
  const { t } = useTranslation("reader");
  if (!state.rows.length)
    return (
      <>
        <p className="mt-2">{t("marks.import.nothingFound")}</p>
        <Skips skipped={state.skipped} />
        <Actions>
          <Button onClick={onClose}>{t("marks.import.close")}</Button>
        </Actions>
      </>
    );
  const options = [{ value: "", label: t("marks.import.skip") }, ...shelfOptions];
  return (
    <>
      {/* Bleeds to the dialog's sides so the scrollbar sits at its border. */}
      <ScrollArea className={cn("mt-4 min-h-0 max-h-[50vh]", surfaceBleedClassName)}>
        <ul className="flex flex-col divide-y divide-border">
          {state.rows.map((row) => (
            <li key={row.key} className="flex flex-col gap-3 py-4 first:pt-0">
              <div className="min-w-0">
                <Body as="p" className="truncate font-serif text-base text-fg">
                  {row.title || t("marks.removedBook")}
                </Body>
                <p className="truncate text-caption text-fg-muted">
                  {[row.authors.join(", "), t("marks.import.count", { count: row.count })].filter(Boolean).join(" · ")}
                </p>
              </div>
              <SearchSelect
                label={t("marks.import.target")}
                value={row.bookId ?? ""}
                options={options}
                onChange={(value) => onTarget(row.key, value || null)}
                matchValue={false}
                searchLabel={t("marks.import.searchBooks")}
                emptyText={t("marks.import.noBooks")}
                placeholder={t("marks.import.pick")}
              />
            </li>
          ))}
        </ul>
      </ScrollArea>
      <Skips skipped={state.skipped} />
      <Actions>
        <Button variant="ghost" onClick={onClose}>
          {t("marks.import.cancel")}
        </Button>
        <Button onClick={onStart} disabled={!state.rows.some((row) => row.bookId)}>
          {t("marks.import.start")}
        </Button>
      </Actions>
    </>
  );
}

function Outcome({ report }: { report: ImportReport }) {
  const { t } = useTranslation("reader");
  const counts = (["placed", "unplaced", "duplicates"] as const).filter((key) => report[key] > 0);
  const reason = (code: string) => describeErrorCode(code)?.body ?? "";
  return (
    <div className="mt-4 flex flex-col gap-2">
      {counts.length > 0 && (
        <ul className="flex flex-col gap-1">
          {counts.map((key) => (
            <li key={key} className="text-fg">
              {t(`marks.import.${key}`, { count: report[key] })}
            </li>
          ))}
        </ul>
      )}
      {report.textUnavailable.map((entry) => (
        <p key={`text:${entry.key}`}>
          {t("marks.import.textUnavailable", { title: entry.title, reason: reason(entry.code) })}
        </p>
      ))}
      {report.failed.map((entry) => (
        <p key={`failed:${entry.key}`} className="text-danger">
          {t("marks.import.bookFailed", { title: entry.title, reason: reason(entry.code) })}
        </p>
      ))}
    </div>
  );
}

function Skips({ skipped }: { skipped: ImportSkips }) {
  const { t } = useTranslation("reader");
  const lines = (
    [
      ["bookmarks", "skippedBookmarks"],
      ["placeholders", "skippedPlaceholders"],
      ["unrecognized", "skippedUnrecognized"],
    ] as const
  ).filter(([key]) => skipped[key] > 0);
  if (!lines.length) return null;
  return (
    <ul className="mt-4 flex flex-col gap-1 text-caption text-fg-muted">
      {lines.map(([key, copy]) => (
        <li key={key}>{t(`marks.import.${copy}`, { count: skipped[key] })}</li>
      ))}
    </ul>
  );
}

function Actions({ children }: { children: ReactNode }) {
  return <div className="mt-6 flex justify-end gap-2">{children}</div>;
}
