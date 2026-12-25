/**
 * The highlights & notes page — the container half. It owns the observation,
 * the selected book's contents read, and opening or deleting a mark
 * (`useAnnotationsWorkspace`), the import from other reading apps
 * (`useAnnotationImport`) and the export (`useAnnotationsExport`); the page
 * itself is `AnnotationsWorkspaceView`.
 */
import { useEffect } from "react";
import { useAtom } from "jotai";
import { usePageTitleInHeader } from "@/features/navigation";
import type { LibraryBook } from "@/features/library";
import { useAnnotationImport } from "../hooks/useAnnotationImport";
import { useAnnotationsWorkspace } from "../hooks/useAnnotationsWorkspace";
import { useAnnotationsExport } from "../hooks/useAnnotationsExport";
import { annotationsPageRequestAtom } from "../state/page-request";
import { AnnotationImportDialog } from "./AnnotationImportDialog";
import { AnnotationsWorkspaceView } from "./AnnotationsWorkspaceView";

export function AnnotationsWorkspace({ books }: { books: LibraryBook[] }) {
  const state = useAnnotationsWorkspace(books);
  const importer = useAnnotationImport(books);
  const titleInHeader = usePageTitleInHeader();
  // That title names a book or a kind, never both: under a book's name all of its marks list.
  const filter = titleInHeader && state.selectedBookId ? "all" : state.filter;
  const { exportNotes, exporting } = useAnnotationsExport({ ...state, filter });
  const [request, setRequest] = useAtom(annotationsPageRequestAtom);
  const { open: openImport } = importer;
  // An export waits for the marks, and fails with them.
  const { isLoading } = state;
  useEffect(() => {
    if (request === null || (request === "export" && isLoading)) return;
    setRequest(null);
    if (request === "import") openImport();
    else void exportNotes();
  }, [request, setRequest, openImport, exportNotes, isLoading]);
  // One still waiting when the page is left is not for the next visit.
  useEffect(() => () => setRequest(null), [setRequest]);
  return (
    <>
      <AnnotationsWorkspaceView
        titleInHeader={titleInHeader}
        books={state.books}
        selectedBookId={state.selectedBookId}
        selectedBook={state.selectedBook}
        onSelectBook={state.selectBook}
        isLoading={state.isLoading}
        loadFailed={state.loadFailed}
        loadErrorCode={state.loadErrorCode}
        onRetry={state.retry}
        chapters={state.chapters}
        filter={filter}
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
        onExport={() => void exportNotes()}
        exporting={exporting}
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
