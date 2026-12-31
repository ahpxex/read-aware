/**
 * Everything the reader can DO to a passage: mark it, note it, look it up, ask
 * about it — and the note editor those actions open.
 *
 * Extracted from FoliateReaderView. Three surfaces invoke the same set of verbs
 * against different targets (a live selection, the annotation under the cursor,
 * the guided-reading unit), which is why they belong together: the target
 * differs, the action does not.
 *
 * Note draft lifetime and conditional saving live in useReaderNoteEditor.
 * Default mark colour is read at action time from shared preferences.
 */
import { useCallback, useRef } from "react";
import type { Dispatch, RefObject, SetStateAction } from "react";
import type { ReadingModePosition, ReadingSelectionSnapshot } from "@read-aware/core";
import { useAtomValue, useSetAtom } from "jotai";
import { askAiRequestAtom } from "@/features/ai/state/chat-intent";
import { selectionActionsAtom } from "@/features/plugins/runtime";
import { selectionActionOver } from "@/features/plugins";
import type { SelectionActionInput, SelectionActionSource } from "@/features/plugins/lib/plugin-types";
import { createHighlight, restoreAnnotation } from "@/features/annotations/lib/annotation-db";
import { useRemovedMarkNotice } from "@/features/annotations";
import { changeObservedAnnotation } from "@/features/annotations/lib/native-annotation-mutations";
import { useBookLanguage } from "./useBookLanguage";
import { useReaderNoteEditor } from "./useReaderNoteEditor";
import type { ReaderAnnotationMarks } from "../lib/observe-reader-annotations";
import type { ActionTarget, MarkChange, MarkStyle } from "../lib/reader-types";
import { getDefaultMarkColor, setDefaultMarkColor } from "@/features/annotations/lib/annotation-prefs";
import type { Highlight, Note, Observed } from "@/features/annotations/lib/annotation-types";
import type { LibraryBook } from "@/features/library/lib/library-types";
import type { SelectionOverlayRect } from "@/features/selection";
import type { SystemTextPassage } from "@/features/selection";
import { useToast } from "@read-aware/ui";
import { describeError, useTranslation } from "@/i18n";
import { createLogger } from "@/platform/logger";

const log = createLogger("reader");

/** The annotation the reader tapped, with the rect its menu anchors to. */
export type ActiveAnnotation = {
  highlight: Highlight;
  anchorRect: SelectionOverlayRect;
} | null;

/** The live text selection, as the reader view tracks it. */
type LiveSelection = {
  text: string;
  cfiRange: string | null;
  chapterHref: string | null;
  context?: string;
  language?: string;
  captured?: ReadingSelectionSnapshot;
  /** Where the selection sits in reader-root coordinates; a note card opens beside it. */
  anchorRect?: SelectionOverlayRect | null;
} | null;

type Options = {
  selectedBook: LibraryBook | null;
  selection: LiveSelection;
  /** What is selected now, for an action that ends after the reader has moved on. */
  selectionRef: RefObject<LiveSelection>;
  activeAnnotation: ActiveAnnotation;
  /** Owned by the view: a relocate clears it, so it cannot live in here. */
  setActiveAnnotation: Dispatch<SetStateAction<ActiveAnnotation>>;
  /** The guided-reading unit currently washed, if that mode is on. */
  textUnitNavigator: {
    current: { text: string; cfiRange: string | null } | null;
    position: ReadingModePosition | null;
  };
  clearSelection: () => void;
  currentChapterHrefRef: RefObject<string | null>;
  /** The marks and notes the open book shows; what the reader does here goes into them at once. */
  marksRef: RefObject<ReaderAnnotationMarks | null>;
  /**
   * The book was removed and the reader has not kept it (useBookRemoval): no
   * new marks or notes. The surfaces show their controls disabled; a shortcut
   * that still asks is told why. An open note card holds its draft.
   */
  marksPaused?: boolean;
};

/** A mark from before marks had styles is a highlight. */
const styleOf = (mark: Highlight): MarkStyle => mark.style ?? "highlight";

async function copyText(text: string) {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  throw new Error("Clipboard unavailable");
}

export function useReaderTextActions({
  selectedBook,
  selection,
  selectionRef,
  activeAnnotation,
  setActiveAnnotation,
  textUnitNavigator,
  clearSelection,
  currentChapterHrefRef,
  marksRef,
  marksPaused = false,
}: Options) {
  const { toast } = useToast();
  const { t: tErrors } = useTranslation(["reader", "common"]);
  // Ref so the failure toasts stay out of every callback's dep list.
  type AnnotationFailureKey =
    "annotations.saveFailed" | "annotations.noteSaveFailed" | "annotations.updateFailed" | "annotations.deleteFailed";
  const failToastRef = useRef<(titleKey: AnnotationFailureKey, error: unknown) => void>(() => {});
  failToastRef.current = (titleKey, error) => {
    toast({
      variant: "destructive",
      title: tErrors(`reader:${titleKey}`),
      description: describeError(error).body,
    });
  };

  const bookLanguage = useBookLanguage(selectedBook?.id);
  const dispatchAskAi = useSetAtom(askAiRequestAtom);
  const pluginSelectionActions = useAtomValue(selectionActionsAtom);
  const lookupAction =
    pluginSelectionActions.find(
      (action) => action.role === "lookup" && action.state?.visible !== false && action.state?.enabled !== false,
    ) ?? null;

  const reportNoteFailure = useCallback((error: unknown, action: "save" | "delete") => {
    log.error(action === "save" ? "failed to save note" : "failed to delete note", error);
    failToastRef.current(action === "save" ? "annotations.noteSaveFailed" : "annotations.deleteFailed", error);
  }, []);

  // Marks change one after another, each from what the last left: a second
  // press before the store has answered the first acts on its result.
  const markingRef = useRef<Promise<unknown>>(Promise.resolve());
  const inTurn = useCallback(<T>(work: () => Promise<T>): Promise<T> => {
    // Each piece of work reports its own failure and never rejects, so the line never stalls.
    const done = markingRef.current.then(work);
    markingRef.current = done;
    return done;
  }, []);

  const offerBack = useRemovedMarkNotice();
  /** Offer a deleted mark or note back: undone, it is on the page again at once. */
  const offerRemoved = useCallback(
    (removed: Observed<Highlight> | Observed<Note>, marks: ReaderAnnotationMarks | null) =>
      offerBack(
        removed,
        () =>
          new Promise<void>((resolve, reject) => {
            void inTurn(() =>
              restoreAnnotation(removed).then((restored) => {
                marks?.created(restored);
                resolve();
              }, reject),
            );
          }),
      ),
    [inTurn, offerBack],
  );
  const noteEditor = useReaderNoteEditor(
    selectedBook?.id,
    clearSelection,
    reportNoteFailure,
    marksRef,
    marksPaused,
    offerRemoved,
  );
  const openNoteCard = noteEditor.open;
  /** Whether a new mark or note must wait; a shortcut that asks anyway is told why. */
  const pausedRef = useRef<() => boolean>(() => false);
  pausedRef.current = () => {
    if (!marksPaused) return false;
    toast({ description: tErrors("reader:bookRemoved.marksPaused") });
    return true;
  };

  const copyTargetText = useCallback(async (text: string) => {
    if (!text) return;
    try {
      await copyText(text);
    } catch {
      // Clipboard access can be unavailable outside a trusted user gesture.
    }
  }, []);

  /**
   * Open the note card for a passage at `anchorRect` (its rect in reader-root
   * coordinates; null centers it): the passage's notes, and a field for
   * another. A note tapped in the text opens its passage the same way.
   */
  const openNotesFor = useCallback(
    (target: ActionTarget, anchorRect: SelectionOverlayRect | null) => {
      if (pausedRef.current()) return;
      // Opening saves an open card first and reports its own failures; nothing to catch here.
      void openNoteCard(target, anchorRect);
    },
    [openNoteCard],
  );
  const openExistingNote = useCallback(
    (note: Note, anchorRect: SelectionOverlayRect | null) => {
      openNotesFor({ text: note.text, cfiRange: note.cfiRange, chapterHref: note.chapterHref }, anchorRect);
    },
    [openNotesFor],
  );

  const pluginInputFor = useCallback(
    (
      target: ActionTarget | null,
      source: SelectionActionSource,
      words?: { context?: string; language?: string },
    ): SelectionActionInput | null => {
      if (!selectedBook || !target) return null;
      const language = words?.language ?? bookLanguage;
      return {
        text: target.text,
        context: words?.context,
        cfiRange: target.cfiRange,
        range: target.range ? structuredClone(target.range) : null,
        chapterHref: target.chapterHref,
        book: { id: selectedBook.id, title: selectedBook.title, author: selectedBook.author },
        source,
        ...(language ? { language } : {}),
      };
    },
    [bookLanguage, selectedBook],
  );

  const runLookupAction = useCallback(
    (input: SelectionActionInput | null) => {
      if (lookupAction && input) selectionActionOver(lookupAction, input).run();
    },
    [lookupAction],
  );

  const requestAskAi = useCallback(
    (target: ActionTarget) => {
      if (!selectedBook) return;
      dispatchAskAi({
        id: crypto.randomUUID(),
        bookId: selectedBook.id,
        attachment: {
          kind: "selection",
          text: target.text,
          cfiRange: target.cfiRange,
          chapterHref: target.chapterHref,
        },
      });
    },
    [dispatchAskAi, selectedBook],
  );

  /** Restyle or recolor a mark. A color chosen becomes the one new marks take. */
  const restyle = useCallback(
    async (marks: ReaderAnnotationMarks, mark: Observed<Highlight>, { style, color }: MarkChange): Promise<boolean> => {
      try {
        // Persist the default before recoloring; failed preferences use the same error surface.
        if (color) await setDefaultMarkColor(color);
        if ((color ?? mark.color) === mark.color && (style ?? styleOf(mark)) === styleOf(mark)) return true;
        const now = await changeObservedAnnotation(mark, {
          op: "recolorHighlight",
          color: color ?? mark.color,
          ...(style ? { style } : {}),
        });
        if (now) marks.changed(now);
        return true;
      } catch (error) {
        log.error("failed to change a mark", error);
        failToastRef.current("annotations.updateFailed", error);
        return false;
      }
    },
    [],
  );

  /**
   * Mark a passage. One that has a mark keeps that one, restyled or recolored:
   * a passage never has two. Returns whether it is marked as asked.
   */
  const markPassage = useCallback(
    (target: ActionTarget, change: MarkChange): Promise<boolean> => {
      if (!selectedBook) return Promise.resolve(false);
      // The marks of the book the reader was in when they asked.
      const marks = marksRef.current;
      return inTurn(async () => {
        const existing = target.cfiRange ? marks?.highlightOn(target.cfiRange) : null;
        if (marks && existing) return restyle(marks, existing, change);
        if (pausedRef.current()) return false;
        try {
          const mark = await createHighlight(
            selectedBook.id,
            target.cfiRange,
            target.chapterHref,
            target.text,
            change.color ?? getDefaultMarkColor(),
            change.style ?? "highlight",
          );
          marks?.created(mark);
        } catch (error) {
          log.error("failed to save highlight", error);
          failToastRef.current("annotations.saveFailed", error);
          return false;
        }
        try {
          if (change.color) await setDefaultMarkColor(change.color);
        } catch (error) {
          // The mark is saved; only the remembered color failed, which the next mark will retry.
          log.warn("failed to remember the mark color", error);
        }
        return true;
      });
    },
    [inTurn, marksRef, restyle, selectedBook],
  );

  /** Remove the mark `find` gives, and offer it back, when its turn comes; one that is gone already needs nothing. */
  const removeMark = useCallback(
    (find: (marks: ReaderAnnotationMarks) => Observed<Highlight> | null): Promise<void> => {
      const marks = marksRef.current;
      return inTurn(async () => {
        const mark = marks && find(marks);
        if (!mark) return;
        try {
          await changeObservedAnnotation(mark, { op: "remove" });
          marks.removed(mark.id);
          offerRemoved(mark, marks);
        } catch (error) {
          log.error("failed to remove annotation", error);
          failToastRef.current("annotations.deleteFailed", error);
        }
      });
    },
    [inTurn, marksRef, offerRemoved],
  );

  // ── Against the live selection ─────────────────────────────────────────────

  const markSelection = useCallback(
    async (style: MarkStyle) => {
      if (!selection) return;
      const saved = await markPassage(
        {
          text: selection.text,
          cfiRange: selection.cfiRange,
          chapterHref: selection.chapterHref,
          range: selection.captured?.range,
        },
        { style },
      );
      // Saving takes a moment, in which the reader may have selected something else.
      const now = selectionRef.current;
      if (saved && now?.cfiRange === selection.cfiRange && now.text === selection.text) clearSelection();
    },
    [clearSelection, markPassage, selection, selectionRef],
  );
  const handleHighlight = useCallback(() => markSelection("highlight"), [markSelection]);
  const handleUnderline = useCallback(() => markSelection("underline"), [markSelection]);

  const handleLookUp = useCallback(() => {
    if (!selection) return;
    runLookupAction(
      pluginInputFor(
        {
          text: selection.text,
          cfiRange: selection.cfiRange,
          chapterHref: selection.chapterHref,
          range: selection.captured?.range,
        },
        "selection",
        selection,
      ),
    );
    clearSelection();
  }, [clearSelection, pluginInputFor, runLookupAction, selection]);

  const handleAddNote = useCallback(() => {
    if (!selection) return;
    openNotesFor(
      {
        text: selection.text,
        cfiRange: selection.cfiRange,
        chapterHref: selection.chapterHref,
        range: selection.captured?.range,
      },
      selection.anchorRect ?? null,
    );
  }, [openNotesFor, selection]);

  const handleAskAI = useCallback(() => {
    if (!selection) return;
    requestAskAi({
      text: selection.text,
      cfiRange: selection.cfiRange,
      chapterHref: selection.chapterHref,
      range: selection.captured?.range,
    });
    clearSelection();
  }, [clearSelection, requestAskAi, selection]);

  // ── Against the annotation the reader tapped ───────────────────────────────

  const activeAnnotationTarget = useCallback((): ActionTarget | null => {
    const highlight = activeAnnotation?.highlight;
    if (!highlight) return null;
    return {
      text: highlight.text,
      cfiRange: highlight.cfiRange,
      chapterHref: highlight.chapterHref,
    };
  }, [activeAnnotation]);

  /** Closes the menu of a mark once it is changed, unless the reader has opened another one's since. */
  const closeMenuOf = useCallback(
    (id: string) => setActiveAnnotation((open) => (open?.highlight.id === id ? null : open)),
    [setActiveAnnotation],
  );

  const handleRecolorAnnotation = useCallback(
    async (color: Highlight["color"]) => {
      if (!activeAnnotation) return;
      const { id } = activeAnnotation.highlight;
      const marks = marksRef.current;
      await inTurn(async () => {
        const mark = marks?.highlight(id);
        if (marks && mark) await restyle(marks, mark, { color });
      });
      closeMenuOf(id);
    },
    [activeAnnotation, closeMenuOf, inTurn, marksRef, restyle],
  );

  const handleRemoveAnnotation = useCallback(async () => {
    if (!activeAnnotation) return;
    const { id } = activeAnnotation.highlight;
    await removeMark((marks) => marks.highlight(id));
    closeMenuOf(id);
  }, [activeAnnotation, closeMenuOf, removeMark]);

  // ── Against the note card's passage ────────────────────────────────────────

  const removePassageMark = useCallback(
    (cfiRange: string) => removeMark((marks) => marks.highlightOn(cfiRange)),
    [removeMark],
  );

  const handleAddNoteForAnnotation = useCallback(() => {
    const target = activeAnnotationTarget();
    if (!target) return;
    openNotesFor(target, activeAnnotation?.anchorRect ?? null);
    setActiveAnnotation(null);
  }, [activeAnnotation, activeAnnotationTarget, openNotesFor, setActiveAnnotation]);

  const handleAskAIAboutAnnotation = useCallback(() => {
    const target = activeAnnotationTarget();
    if (!target) return;
    requestAskAi(target);
    setActiveAnnotation(null);
  }, [activeAnnotationTarget, requestAskAi, setActiveAnnotation]);

  // ── Against the guided-reading unit ────────────────────────────────────────

  const navigatorTarget = useCallback((): ActionTarget | null => {
    const unit = textUnitNavigator.current;
    if (!unit) return null;
    const location = textUnitNavigator.position?.location;
    return {
      text: unit.text,
      cfiRange: unit.cfiRange,
      chapterHref: currentChapterHrefRef.current,
      range:
        location && location.bookId === selectedBook?.id && location.cfi === unit.cfiRange
          ? { bookId: location.bookId, contentVersion: location.contentVersion, cfi: location.cfi }
          : null,
    };
  }, [currentChapterHrefRef, textUnitNavigator, selectedBook?.id]);

  const handleNavigatorMark = useCallback(
    async (style: MarkStyle) => {
      const target = navigatorTarget();
      if (target) await markPassage(target, { style });
    },
    [markPassage, navigatorTarget],
  );

  /** `anchorRect` is the menu's anchor when one opened it; a shortcut has none. */
  const handleNavigatorAddNote = useCallback(
    (anchorRect: SelectionOverlayRect | null = null) => {
      const target = navigatorTarget();
      if (!target) return;
      openNotesFor(target, anchorRect);
    },
    [navigatorTarget, openNotesFor],
  );

  const handleNavigatorLookUp = useCallback(() => {
    runLookupAction(pluginInputFor(navigatorTarget(), "navigator"));
  }, [navigatorTarget, pluginInputFor, runLookupAction]);

  const handleNavigatorAskAI = useCallback(() => {
    const target = navigatorTarget();
    if (!target) return;
    requestAskAi(target);
  }, [navigatorTarget, requestAskAi]);

  /**
   * The input a plugin selection action receives, for whichever surface is
   * asking. Callers name the surface; which passage that means stays in here.
   */
  const pluginInputForSource = useCallback(
    (source: SelectionActionSource): SelectionActionInput | null => {
      if (source === "selection") {
        if (!selection) return null;
        return pluginInputFor(
          {
            text: selection.text,
            cfiRange: selection.cfiRange,
            chapterHref: selection.chapterHref,
            range: selection.captured?.range,
          },
          "selection",
          selection,
        );
      }
      if (source === "navigator") return pluginInputFor(navigatorTarget(), "navigator");
      return pluginInputFor(activeAnnotationTarget(), "annotation");
    },
    [activeAnnotationTarget, navigatorTarget, pluginInputFor, selection],
  );

  /**
   * The passage a system text service (Look Up, an Android text app, Share)
   * acts on, for whichever surface is asking — the same passage its plugin
   * actions receive — with the rect its menu is anchored to.
   */
  const systemTextPassageFor = useCallback(
    (source: SelectionActionSource): SystemTextPassage | null => {
      if (source === "selection") {
        if (!selection) return null;
        return {
          text: selection.text,
          cfiRange: selection.cfiRange,
          anchorRect: selection.anchorRect ?? null,
        };
      }
      if (source === "navigator") {
        const target = navigatorTarget();
        return target ? { text: target.text, cfiRange: target.cfiRange, anchorRect: null } : null;
      }
      const target = activeAnnotationTarget();
      return target
        ? { text: target.text, cfiRange: target.cfiRange, anchorRect: activeAnnotation?.anchorRect ?? null }
        : null;
    },
    [activeAnnotation, activeAnnotationTarget, navigatorTarget, selection],
  );

  return {
    copyTargetText,
    // selection
    handleHighlight,
    handleUnderline,
    handleAddNote,
    handleLookUp,
    handleAskAI,
    // active annotation
    handleRecolorAnnotation,
    handleRemoveAnnotation,
    handleAddNoteForAnnotation,
    handleAskAIAboutAnnotation,
    // guided-reading unit
    handleNavigatorMark,
    handleNavigatorAddNote,
    handleNavigatorLookUp,
    handleNavigatorAskAI,
    openExistingNote,
    /** Open the note card on a passage (one with questions asked about it, say). */
    openPassageNotes: openNotesFor,
    /** Ask the AI about a passage: it goes into the chat's composer. */
    askAboutPassage: requestAskAi,
    pluginInputForSource,
    systemTextPassageFor,
    // note editor
    noteEditor,
    markPassage,
    removePassageMark,
  };
}
