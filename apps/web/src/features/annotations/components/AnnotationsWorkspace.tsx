/**
 * The highlights & notes page — the container half. It owns the observation,
 * the selected book's contents read, and opening or deleting a mark
 * (`useAnnotationsWorkspace`) and the import from other reading apps
 * (`useAnnotationImport`); the page itself is `AnnotationsWorkspaceView`.
 */
import { useEffect } from "react";
import { useAtom } from "jotai";
import { usePageTitleInHeader } from "@/features/navigation";
import type { LibraryBook } from "@/features/library";
import { useAnnotationImport } from "../hooks/useAnnotationImport";
import { useAnnotationsWorkspace } from "../hooks/useAnnotationsWorkspace";
import { annotationImportRequestedAtom } from "../state/import-request";
import { AnnotationImportDialog } from "./AnnotationImportDialog";
import { AnnotationsWorkspaceView } from "./AnnotationsWorkspaceView";

export function AnnotationsWorkspace({ books }: { books: LibraryBook[] }) {
  const state = useAnnotationsWorkspace(books);
  const importer = useAnnotationImport(books);
  const [importRequested, setImportRequested] = useAtom(annotationImportRequestedAtom);
  const { open: openImport } = importer;
  useEffect(() => {
    if (!importRequested) return;
    setImportRequested(false);
    openImport();
  }, [importRequested, setImportRequested, openImport]);
  return (
    <>
      <AnnotationsWorkspaceView
        titleInHeader={usePageTitleInHeader()}
        books={state.books}
        selectedBookId={state.selectedBookId}
        selectedBook={state.selectedBook}
        onSelectBook={state.selectBook}
        isLoading={state.isLoading}
        loadFailed={state.loadFailed}
        loadErrorCode={state.loadErrorCode}
        onRetry={state.retry}
        chapters={state.chapters}
        filter={state.filter}
        onFilterChange={state.setFilter}
        query={state.query}
        onQueryChange={state.setQuery}
        searchOpen={state.searchOpen}
        onCloseSearch={state.closeSearch}
        onOpenPassage={state.openPassage}
        onDelete={state.remove}
        questions={{
          failure: state.questionsFailure,
          onRetry: state.retryQuestions,
          onOpen: state.openQuestion,
          onDelete: state.removeQuestion,
        }}
        onImport={importer.available ? importer.open : undefined}
      />
      <AnnotationImportDialog
        state={importer.state}
        shelfOptions={importer.shelfOptions}
        onClose={importer.close}
        onChoose={() => void importer.choose()}
        onTarget={importer.setTarget}
        onStart={() => void importer.start()}
      />
    </>
  );
}
