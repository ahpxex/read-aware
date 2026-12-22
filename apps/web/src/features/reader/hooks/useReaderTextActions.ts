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
import type { RefObject } from "react";
import type { ReadingModePosition, ReadingSelectionSnapshot } from "@read-aware/core";
import { useAtomValue, useSetAtom } from "jotai";
import { askAiRequestAtom } from "@/features/ai/state/chat-intent";
import { selectionActionsAtom } from "@/features/plugins/state/plugin-store";
import { runPluginContribution } from "@/features/plugins/lib/run-result";
import type { SelectionActionInput, SelectionActionSource } from "@/features/plugins/lib/plugin-types";
import { createHighlight } from "@/features/annotations/lib/annotation-db";
import { changeObservedAnnotation } from "@/features/annotations/lib/native-annotation-mutations";
import { useReaderNoteEditor } from "./useReaderNoteEditor";
import type { ActionTarget } from "../lib/reader-types";
import { getDefaultMarkColor, setDefaultMarkColor } from "@/features/annotations/lib/annotation-prefs";
import type { Highlight, Note } from "@/features/annotations/lib/annotation-types";
import type { LibraryBook } from "@/features/library/lib/library-types";
import type { SelectionOverlayRect } from "../lib/selection-overlay";
import type { SystemTextPassage } from "./useSystemTextActions";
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
  captured?: ReadingSelectionSnapshot;
  /** Where the selection sits in reader-root coordinates; a note card opens beside it. */
  anchorRect?: SelectionOverlayRect | null;
} | null;

type Options = {
  selectedBook: LibraryBook | null;
  selection: LiveSelection;
  activeAnnotation: ActiveAnnotation;
  /** Owned by the view: a relocate clears it, so it cannot live in here. */
  setActiveAnnotation: (value: ActiveAnnotation) => void;
  /** The guided-reading unit currently washed, if that mode is on. */
  textUnitNavigator: {
    current: { text: string; cfiRange: string | null } | null;
    position: ReadingModePosition | null;
  };
  clearSelection: () => void;
  currentChapterHrefRef: RefObject<string | null>;
  /** Receives the stored row of a mark this reader just saved, so it is drawn
   *  without waiting for the next annotation snapshot. */
  onMarkSaved: (highlight: Highlight) => void;
  /**
   * The book was removed and the reader has not kept it (useBookRemoval): no
   * new marks or notes. The surfaces show their controls disabled; a shortcut
   * that still asks is told why. An open note card holds its draft.
   */
  marksPaused?: boolean;
};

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
  activeAnnotation,
  setActiveAnnotation,
  textUnitNavigator,
  clearSelection,
  currentChapterHrefRef,
  onMarkSaved,
  marksPaused = false,
}: Options) {
  const { toast } = useToast();
  const { t: tErrors } = useTranslation(["reader", "common"]);
  // Ref so the failure toasts stay out of every callback's dep list.
  type AnnotationFailureKey =
    | "annotations.saveFailed"
    | "annotations.noteSaveFailed"
    | "annotations.updateFailed"
    | "annotations.deleteFailed";
  const failToastRef = useRef<(titleKey: AnnotationFailureKey, error: unknown) => void>(() => {});
  failToastRef.current = (titleKey, error) => {
    toast({
      variant: "destructive",
      title: tErrors(`reader:${titleKey}`),
      description: describeError(error).body,
    });
  };

  const onMarkSavedRef = useRef(onMarkSaved);
  onMarkSavedRef.current = onMarkSaved;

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
  const noteEditor = useReaderNoteEditor(selectedBook?.id, clearSelection, reportNoteFailure, marksPaused);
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
    (target: ActionTarget | null, source: SelectionActionSource, context?: string): SelectionActionInput | null => {
      if (!selectedBook || !target) return null;
      return {
        text: target.text,
        context,
        cfiRange: target.cfiRange,
        range: target.range ? structuredClone(target.range) : null,
        chapterHref: target.chapterHref,
        book: { id: selectedBook.id, title: selectedBook.title, author: selectedBook.author },
        source,
      };
    },
    [selectedBook],
  );

  const runLookupAction = useCallback(
    (input: SelectionActionInput | null) => {
      if (!lookupAction || !input) return;
      void runPluginContribution(lookupAction.pluginId, lookupAction.pluginName, () => lookupAction.run(input), {
        presentation: lookupAction.presentation,
        owner: lookupAction.run,
      });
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

  /** Persist and draw a mark over a passage. Returns whether it saved. */
  const saveMark = useCallback(
    async (
      target: ActionTarget,
      color: Highlight["color"],
      style: NonNullable<Highlight["style"]>,
    ): Promise<boolean> => {
      if (!selectedBook || pausedRef.current()) return false;
      let saved: Highlight;
      try {
        saved = await createHighlight(selectedBook.id, target.cfiRange, target.chapterHref, target.text, color, style);
      } catch (highlightError) {
        log.error("failed to save highlight", highlightError);
        failToastRef.current("annotations.saveFailed", highlightError);
        return false;
      }
      onMarkSavedRef.current(saved);
      return true;
    },
    [selectedBook],
  );

  // ── Against the live selection ─────────────────────────────────────────────

  const handleHighlight = useCallback(
    async (color: Highlight["color"] = getDefaultMarkColor(), style: NonNullable<Highlight["style"]> = "highlight") => {
      if (!selection) return;
      const saved = await saveMark(
        {
          text: selection.text,
          cfiRange: selection.cfiRange,
          chapterHref: selection.chapterHref,
          range: selection.captured?.range,
        },
        color,
        style,
      );
      if (saved) clearSelection();
    },
    [clearSelection, saveMark, selection],
  );

  const handleUnderline = useCallback(() => {
    void handleHighlight(getDefaultMarkColor(), "underline");
  }, [handleHighlight]);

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
        selection.context,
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

  const handleRecolorAnnotation = useCallback(
    async (color: Highlight["color"]) => {
      if (!activeAnnotation) return;
      try {
        // Persist the default before recoloring; failed preferences use the same error surface.
        await setDefaultMarkColor(color);
        await changeObservedAnnotation(activeAnnotation.highlight, { op: "recolorHighlight", color });
      } catch (recolorError) {
        log.error("failed to recolor annotation", recolorError);
        failToastRef.current("annotations.updateFailed", recolorError);
      }
      setActiveAnnotation(null);
    },
    [activeAnnotation, setActiveAnnotation],
  );

  const handleRemoveAnnotation = useCallback(async () => {
    if (!activeAnnotation) return;
    const { highlight } = activeAnnotation;
    try {
      await changeObservedAnnotation(highlight, { op: "remove" });
    } catch (removeError) {
      log.error("failed to remove annotation", removeError);
      failToastRef.current("annotations.deleteFailed", removeError);
    }
    setActiveAnnotation(null);
  }, [activeAnnotation, setActiveAnnotation]);

  // ── Against the note card's passage ────────────────────────────────────────

  /**
   * Mark the open note card's passage: restyle or recolor its mark, or create
   * one. The color becomes the default for new marks, as a recolor does.
   */
  const setPassageMark = useCallback(
    async (
      target: ActionTarget,
      existing: Highlight | null,
      style: NonNullable<Highlight["style"]>,
      color: Highlight["color"],
    ) => {
      if (!existing) {
        if (!(await saveMark(target, color, style))) return;
        try {
          await setDefaultMarkColor(color);
        } catch (preferenceError) {
          // The mark is saved; only the remembered color failed, which the next mark will retry.
          log.warn("failed to remember the mark color", preferenceError);
        }
        return;
      }
      try {
        await setDefaultMarkColor(color);
        await changeObservedAnnotation(existing, { op: "recolorHighlight", color, style });
      } catch (recolorError) {
        log.error("failed to restyle annotation", recolorError);
        failToastRef.current("annotations.updateFailed", recolorError);
      }
    },
    [saveMark],
  );

  const removePassageMark = useCallback(async (existing: Highlight) => {
    try {
      await changeObservedAnnotation(existing, { op: "remove" });
    } catch (removeError) {
      log.error("failed to remove annotation", removeError);
      failToastRef.current("annotations.deleteFailed", removeError);
    }
  }, []);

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
    async (style: NonNullable<Highlight["style"]>) => {
      const target = navigatorTarget();
      if (!target) return;
      await saveMark(target, getDefaultMarkColor(), style);
    },
    [navigatorTarget, saveMark],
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
          selection.context,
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
    setPassageMark,
    removePassageMark,
  };
}
