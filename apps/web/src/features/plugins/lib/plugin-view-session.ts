import { composeWith, type PluginDraftTarget } from "./plugin-draft";
import { AppError } from "@read-aware/core";
import { normalizeScopeChange } from "./plugin-books-scope";
import type {
  PluginBooksScopeChange,
  PluginToast,
  PluginView,
  PluginViewCloseReason,
  PluginViewContent,
  PluginViewResult,
} from "./plugin-types";
import type { PluginResultAnchor, PluginResultOptions } from "../components/plugin-view-types";
import { navigatePluginViewStack, normalizePluginView, PluginViewError, type PluginViewPlace } from "./plugin-view";
import { pluginViewSize, type PluginViewSize } from "./plugin-view-layout";
import {
  observePluginCallbackOwners,
  releasePluginCallbacks,
  retainPluginCallbacks,
} from "../runtime/plugin-callback-wire";
import { createLogger } from "@/platform/logger";
import { normalizePluginToast, showPluginFailureToast, showPluginToast } from "./plugin-toast";
import { PluginLiveView } from "./plugin-live-view";
import { PluginFormDrafts } from "./plugin-form-drafts";
import { ownPluginViewClose } from "./plugin-view-close";

const log = createLogger("plugin-views");
type OwnedView = { view: PluginView; renderKey: number; dispose: () => void };
type Frame = OwnedView & {
  notifyClosed(reason: PluginViewCloseReason): void;
  forms: PluginFormDrafts;
  rendered?: () => void;
  live?: PluginLiveView;
  liveError?: unknown;
  /** Replace this frame's content in place, keeping its identity and drafts. */
  swap(next: PluginViewContent): void;
  /** Plugin-computed list search: the text last answered and the latest request. */
  searchQuery: string;
  searchRequest: number;
};
type Effects = {
  close?: () => void;
  /** The plugin stopped, and its view with it; a container that does not say what then follows closes. */
  retired?: () => void;
  refresh?: () => void;
  /** The message field the view was opened from, for the words it answers with. */
  draft?: PluginDraftTarget;
  /** What the page the view stands on is looking at; absent where no page has a scope. */
  scope?: (change: PluginBooksScopeChange) => void;
  toast?: (message: PluginToast) => void;
  failure?: (error: unknown) => void;
};
export type PluginViewSnapshot = {
  stack: readonly PluginView[];
  /** Explicit navigation replaces UI state, unlike a refresh of root data. */
  renderKey: number | null;
  forms: PluginFormDrafts | null;
  busy: boolean;
  error: boolean;
  liveError: unknown;
  /** Text the top frame's plugin-computed search last answered; "" without one. */
  searchQuery: string;
  /**
   * The host cannot store this view's form values right now. Set beside the
   * root it applies to, so a form sees the lock lift together with the view
   * built after it, never paired with the view built while it held.
   */
  formsLocked: boolean;
  dialog: {
    requestId: number;
    title: string;
    session: PluginViewSession;
    /** Set once from the view the dialog opens with; standard while it loads. */
    size?: PluginViewSize;
    /** Opened from words of the view under it, and shown beside them. */
    beside?: PluginResultAnchor;
  } | null;
};

/** Own the normalized callbacks, not discarded fields from a raw declaration. */
function ownView(raw: PluginView, onRetired: () => void, renderKey: number, place: PluginViewPlace): OwnedView {
  const releaseRaw = retainPluginCallbacks(raw);
  try {
    const view = normalizePluginView(raw, place);
    const unwatch = observePluginCallbackOwners(raw, onRetired);
    let releaseView: () => void;
    try {
      releaseView = retainPluginCallbacks(view);
    } catch (error) {
      unwatch();
      throw error;
    }
    return {
      view,
      renderKey,
      dispose: () => {
        unwatch();
        releaseView();
      },
    };
  } finally {
    releaseRaw();
  }
}

/** Resource ownership and async navigation are independent of React rendering. */
export class PluginViewSession {
  private frames: Frame[] = [];
  private root: PluginView | null | undefined;
  private epoch = 0;
  private active = true;
  private shown = true;
  private nextRequest = 0;
  private nextFrameKey = 0;
  private inlineRequest = 0;
  private readonly foreground = new Set<number>();
  private readonly listeners = new Set<() => void>();
  private snapshot: PluginViewSnapshot = {
    stack: [],
    renderKey: null,
    forms: null,
    busy: false,
    error: false,
    liveError: null,
    searchQuery: "",
    formsLocked: false,
    dialog: null,
  };

  constructor(
    private effects: Effects = {},
    private readonly parent?: PluginViewSession,
    /** What opens over a view stands in the same place. */
    private readonly place: PluginViewPlace = parent?.place ?? {},
  ) {}
  configure(effects: Effects): void {
    this.effects = effects;
  }
  getSnapshot = (): PluginViewSnapshot => this.snapshot;
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private publish(patch: Partial<PluginViewSnapshot> = {}): void {
    const dialog = patch.dialog === undefined ? this.snapshot.dialog : patch.dialog;
    for (const frame of this.frames) {
      const visible = this.active && this.shown && frame === this.frames.at(-1) && !dialog;
      frame.live?.setVisible(visible);
      if (!visible) frame.forms.hide();
    }
    this.snapshot = {
      ...this.snapshot,
      stack: this.frames.map((frame) => frame.view),
      renderKey: this.frames.at(-1)?.renderKey ?? null,
      forms: this.frames.at(-1)?.forms ?? null,
      busy: this.foreground.size > 0,
      liveError: this.frames.at(-1)?.liveError ?? null,
      searchQuery: this.frames.at(-1)?.searchQuery ?? "",
      ...patch,
    };
    for (const listener of [...this.listeners]) listener();
  }

  private release(dispose: () => void): void {
    try {
      dispose();
    } catch (error) {
      log.warn("View callback cleanup failed", error);
    }
  }

  private replaceFrames(next: Frame[], reason: PluginViewCloseReason): void {
    const previous = this.frames;
    this.frames = next;
    for (const frame of previous)
      if (!next.includes(frame)) {
        this.release(() => frame.notifyClosed(reason));
        this.release(frame.dispose);
        if (!next.some((candidate) => candidate.forms === frame.forms)) frame.forms.dispose();
      }
  }

  private ownFrame(raw: PluginView, renderKey: number, forms?: PluginFormDrafts): Frame {
    let current = ownView(raw, this.retire, renderKey, this.place);
    const closed = ownPluginViewClose(current.view.onClose);
    let painted: OwnedView | undefined;
    const swap = (next: PluginViewContent) => {
      const replacement = ownView(next, this.retire, renderKey, this.place);
      const previous = current;
      current = replacement;
      frame.view = replacement.view;
      frame.forms.reconcile(replacement.view);
      // Keep only the visible callbacks plus the latest unpainted snapshot.
      // A button in the old React commit must not lose its handle mid-click.
      if (previous !== painted) this.release(previous.dispose);
      this.publish();
    };
    const frame: Frame = {
      ...current,
      notifyClosed: closed.notify,
      forms: forms ?? new PluginFormDrafts(current.view),
      swap,
      searchQuery: "",
      searchRequest: 0,
      rendered: () => {
        const prior = painted;
        painted = current;
        if (prior && prior !== current) this.release(prior.dispose);
      },
      dispose: () => {
        closed.dispose();
        frame.live?.dispose();
        current.dispose();
        if (painted && painted !== current) painted.dispose();
      },
    };
    try {
      if (forms) forms.reconcile(current.view);
      if (current.view.live)
        frame.live = new PluginLiveView(current.view.live, swap, (error) => {
          frame.liveError = error;
          this.publish();
        });
      return frame;
    } catch (error) {
      closed.dispose();
      current.dispose();
      if (!forms) frame.forms.dispose();
      throw error;
    }
  }

  acknowledgeRender = (view: PluginView | null): void => {
    const frame = this.frames.at(-1);
    if (frame?.view === view) frame.rendered?.();
  };

  retryLive = (): void => {
    const frame = this.frames.at(-1);
    if (!this.active || !frame?.live) return;
    frame.liveError = null;
    frame.live.retry();
    this.publish();
  };

  setFormsLocked(locked: boolean): void {
    if (this.snapshot.formsLocked !== locked) this.publish({ formsLocked: locked });
  }

  setRoot(view: PluginView | null): void {
    if (this.root === view) return;
    this.root = view;
    this.epoch++;
    this.foreground.clear();
    this.closeDialog(false, view ? "refreshed" : "unmounted");
    let frame: Frame | undefined;
    let error = false;
    try {
      // Live root-data refreshes retain drafts. An explicit action returning a
      // view below always receives a new key, even at the same stack depth.
      const previous = this.frames.length === 1 ? this.frames[0] : undefined;
      if (view) frame = this.ownFrame(view, previous?.renderKey ?? ++this.nextFrameKey, previous?.forms);
    } catch (failure) {
      error = true;
      log.error("Plugin root view failed validation", failure);
      this.release(() => releasePluginCallbacks(view));
    }
    this.replaceFrames(frame ? [frame] : [], view ? "refreshed" : "unmounted");
    this.publish({ error });
  }

  /** Whether its container is on screen. Out of sight the session keeps its pages and drafts, and no frame is live. */
  setShown(shown: boolean): void {
    if (this.shown === shown) return;
    this.shown = shown;
    this.publish();
  }

  resume(): void {
    this.active = true;
    this.publish();
  }
  suspend(): number {
    this.active = false;
    for (const frame of this.frames) frame.live?.setVisible(false);
    this.foreground.clear();
    return ++this.epoch;
  }
  disposeIfSuspended(epoch: number): void {
    if (!this.active && this.epoch === epoch) this.dispose();
  }
  /**
   * A write-through form debounces its edits; the frame writes them while it
   * is still the top page, before an action, Back or unmounting replaces it.
   * Later, `runFrom` would rightly refuse them as a stale page's. A new root
   * (a live refresh) keeps the frame's drafts, so it writes nothing here.
   */
  flushPendingForms(): void {
    if (this.active) this.frames.at(-1)?.forms.flushPending();
  }
  dispose(reason: PluginViewCloseReason = "unmounted"): void {
    // A dialog's session closes here while still running.
    this.flushPendingForms();
    this.suspend();
    this.root = undefined;
    this.closeDialog(false, reason);
    this.replaceFrames([], reason);
    this.publish();
  }
  close = (): void => {
    this.dispose("closed");
    this.effects.close?.();
  };
  private retire = (): void => {
    this.dispose("closed");
    (this.effects.retired ?? this.effects.close)?.();
  };
  /** Nested dialogs write where the view under them was opened from. */
  private get draftTarget(): PluginDraftTarget | undefined {
    return this.effects.draft ?? this.parent?.draftTarget;
  }
  /** A dialog changes the page under it. */
  private get scopeTarget(): Effects["scope"] {
    return this.effects.scope ?? this.parent?.scopeTarget;
  }
  private dismissAll(): void {
    if (!this.active) return;
    if (!this.parent) this.close();
    // A detached child must not dismiss a replacement dialog or presentation.
    else if (this.parent.snapshot.dialog?.session === this) this.parent.dismissAll();
  }
  back = (): void => {
    if (!this.active || this.frames.length < 2) return;
    this.flushPendingForms();
    this.epoch++;
    this.foreground.clear();
    this.closeDialog(false, "back");
    this.replaceFrames(this.frames.slice(0, -1), "back");
    this.publish();
  };
  closeDialog = (refresh = false, reason: PluginViewCloseReason = "closed"): void => {
    const previous = this.snapshot.dialog;
    if (!previous) return;
    this.snapshot = { ...this.snapshot, dialog: null };
    previous.session.dispose(reason);
    this.publish();
    if (refresh) this.effects.refresh?.();
  };

  /** An unmount flush or stale UI event must never execute as the next page. */
  runFrom = (
    renderKey: number | null,
    run: () => PluginViewResult | Promise<PluginViewResult>,
    options?: PluginResultOptions,
  ): Promise<PluginViewResult> => {
    if (renderKey === null || this.frames.at(-1)?.renderKey !== renderKey || this.snapshot.dialog)
      return Promise.resolve(null);
    return this.run(run, options);
  };

  /**
   * Answer a plugin-computed list search. The answer swaps the frame's content
   * in place — the live-update lifecycle, not navigation — so the field keeps
   * its text, focus and caret and no busy overlay covers the typing. Only the
   * latest request may answer; a stale or null answer changes nothing.
   */
  refine = async (
    renderKey: number | null,
    query: string,
    run: () => PluginViewResult | Promise<PluginViewResult>,
  ): Promise<void> => {
    const frame = this.frames.at(-1);
    if (renderKey === null || !this.active || !frame || frame.renderKey !== renderKey || this.snapshot.dialog) return;
    frame.searchQuery = query;
    this.publish();
    const epoch = this.epoch,
      request = ++frame.searchRequest;
    const current = () =>
      this.active && epoch === this.epoch && frame === this.frames.at(-1) && request === frame.searchRequest;
    let releaseResult = () => {};
    try {
      const result = await run();
      releaseResult = retainPluginCallbacks(result);
      if (!current() || result == null) return;
      if (
        typeof result !== "object" ||
        Array.isArray(result) ||
        !result.view ||
        Object.keys(result).some((key) => key !== "view")
      ) {
        throw new PluginViewError("A search answer must contain only a view");
      }
      if ("live" in result.view || "onClose" in result.view)
        throw new PluginViewError("A search answer must contain only view content");
      frame.swap(result.view);
    } catch (error) {
      log.error("Plugin list search failed", error);
      if (current()) {
        if (this.effects.failure) this.effects.failure(error);
        else showPluginFailureToast(undefined, error);
      }
    } finally {
      this.release(releaseResult);
    }
  };

  run = async (
    run: () => PluginViewResult | Promise<PluginViewResult>,
    options?: PluginResultOptions,
  ): Promise<PluginViewResult> => {
    if (!this.active || !this.frames.length) return null;
    // A background run is itself such a write; anything else may navigate.
    if (!options?.background) this.flushPendingForms();
    const source = this.frames.at(-1);
    const epoch = this.epoch;
    const request = ++this.nextRequest;
    const dialog = options?.presentation === "dialog";
    if (dialog) {
      this.closeDialog(false, "replaced");
      this.publish({
        dialog: {
          requestId: request,
          title: options?.dialogTitle ?? "",
          session: new PluginViewSession({}, this),
          beside: options?.beside,
        },
      });
    } else {
      this.inlineRequest = request;
      if (!options?.background) this.foreground.add(request);
      this.publish();
    }
    const current = () =>
      this.active &&
      epoch === this.epoch &&
      source === this.frames.at(-1) &&
      (dialog ? this.snapshot.dialog?.requestId === request : this.inlineRequest === request);
    let releaseResult = () => {};
    try {
      const result = await run();
      releaseResult = retainPluginCallbacks(result);
      if (!current()) return null;
      if (result == null) {
        if (dialog) this.closeDialog();
        return result;
      }
      if (typeof result !== "object" || Array.isArray(result))
        throw new PluginViewError("Plugin action result must be an object");
      if (result.close !== undefined && result.close !== false && result.close !== true && result.close !== "all") {
        throw new PluginViewError("Plugin close must be a boolean or all");
      }
      if (result.toast !== undefined) normalizePluginToast(result.toast);
      if (result.scope !== undefined) {
        const change = normalizeScopeChange(result.scope);
        const target = this.scopeTarget;
        if (!target) throw new AppError("plugin/invalid-input", "There is no page here whose scope could change");
        target(change);
      }
      if (result.draft !== undefined) {
        composeWith(this.draftTarget, result.draft);
        this.dismissAll();
      } else if (result.fieldErrors) {
        if (dialog) throw new PluginViewError("Dialog item cannot return form field errors");
      } else if (result.view) {
        if (dialog) {
          const child = this.snapshot.dialog!.session;
          child.setRoot(result.view);
          const opened = child.getSnapshot().stack[0];
          if (opened) this.publish({ dialog: { ...this.snapshot.dialog!, size: pluginViewSize(opened) } });
        } else {
          const frame = this.ownFrame(result.view, ++this.nextFrameKey);
          try {
            const navigation = result.navigation === undefined ? options?.navigation : result.navigation;
            const next = navigatePluginViewStack(
              this.frames.map((item) => item.view),
              frame.view,
              navigation,
            );
            const existing = new Map(this.frames.map((item) => [item.view, item]));
            this.replaceFrames(
              next.map((view) => (view === frame.view ? frame : existing.get(view)!)),
              result.navigation === "reset" ? "reset" : "replaced",
            );
          } catch (error) {
            this.release(frame.dispose);
            frame.forms.dispose();
            throw error;
          }
          this.closeDialog();
          this.publish();
        }
      } else if (result.navigation) throw new PluginViewError("Plugin navigation requires a view");
      else if (result.close === "all") this.dismissAll();
      else if (result.close) {
        if (dialog) this.closeDialog(true);
        else this.close();
      } else if (dialog) this.closeDialog();
      if (result.toast !== undefined) (this.effects.toast ?? showPluginToast)(result.toast);
      return result;
    } catch (error) {
      log.error("Plugin view action failed", error);
      if (current()) {
        if (dialog) this.closeDialog();
        if (this.effects.failure) this.effects.failure(error);
        else showPluginFailureToast(undefined, error);
      }
      return null;
    } finally {
      this.release(releaseResult);
      this.foreground.delete(request);
      if (this.active) this.publish();
    }
  };
}
