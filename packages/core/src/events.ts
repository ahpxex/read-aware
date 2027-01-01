import type { BookmarkKind, BookmarkTarget } from "./bookmarks";
import type { ReminderFields } from "./reminders";
import type { MetadataFields } from "./book-metadata";
import type { BookTextRange } from "./book-range";
// Event-sourced foundation. `raw events` are the unit of sync; every higher
// layer (core projections, working / long-term memory, context bundles, the
// vector index) is a local projection rebuilt from this append-only log.
// See CLAUDE.md > Memory and docs/architecture/data-model.md.
//
// This file is the CANONICAL event registry. Runtime migrations in
// crates/store/src/storage/schema.rs and docs/architecture/data-model.md
// must agree with the variants declared here. Every column
// a projection table marks NOT NULL has to be derivable from some event payload
// (or from the envelope's HLC wall time), or the projection cannot be rebuilt.
//
// Naming: `aggregate.verbInPast`, dot + camelCase (e.g. `book.metadataEdited`).

import type {
  BookFormat,
  CoverStatus,
  EventOrigin,
  HighlightColor,
  HighlightStyle,
  Id,
  IsoDate,
  MemoryFeedbackSignal,
  ReadingStatus,
  UserFontFormat,
} from "./entities";

/**
 * Hybrid Logical Clock stamp — gives every event a total, causally-consistent
 * order across devices so two local logs can be merged deterministically.
 */
export interface HlcStamp {
  /** Wall-clock milliseconds at emit time. */
  wallMs: number;
  /** Monotonic counter to break ties within the same wallMs on one device. */
  counter: number;
  /** Stable per-device id; the final tiebreaker. */
  deviceId: string;
}

export interface DomainEventEnvelope<T extends string = string, P = unknown> {
  /** Globally unique event id (uuid). */
  id: Id;
  /** Discriminator. */
  type: T;
  /** Ordering + sync key. */
  hlc: HlcStamp;
  /**
   * Payload version. Bump (and add a new payload variant) instead of mutating
   * an existing shape — replay of historical events must never break. Mirrors
   * domain_events.schema_version.
   */
  schemaVersion?: number;
  /** Operator identity; `"local"` on the single-user desktop app today. */
  actorId?: Id;
  /**
   * Which software actor produced the event (user action, agent runtime,
   * background machinery, or a plugin write). Orthogonal to `actorId` — the
   * operator stays the same person when a plugin writes on their behalf.
   * Defaults to `"user"`. This is what makes plugin writes auditable and
   * per-plugin compensation (e.g. cleanup after uninstall) possible.
   */
  origin?: EventOrigin;
  /**
   * When the recorded fact happened (ISO-8601 UTC), for display and audit.
   * Usually equals the HLC wall time and may be omitted (the store derives it
   * from the HLC). It diverges on genesis backfill: events synthesized for
   * pre-event-era rows carry the row's historical timestamp here while their
   * HLC is stamped at synthesis time (the HLC orders the log, it is not a
   * display time — and reusing historical millis would risk colliding with
   * stamps already handed out).
   */
  createdAt?: string;
  /** Event-specific data. */
  payload: P;
}

/**
 * Where a text-unit reading mode (sentence-by-sentence, paragraph-by-paragraph)
 * rests within the reading position it was observed with. The CFI addresses
 * content, so any device holding the same `contentVersion` can resume on the
 * unit that contains it, whichever mode or unit it reads with.
 */
export type ReadingModeResume = {
  modeKey: string;
  unitId: string;
  contentVersion: string;
  cfi: string;
};

// Append new variants below; never repurpose or mutate an existing variant's
// shape (it breaks replay). Projection timestamps (created_at / updated_at /
// last_opened_at …) are derived from the envelope `createdAt` (which defaults
// to the HLC wall time) unless a payload field is called out explicitly.
export type DomainEvent =
  // Full restore decisions are recorded as bounded chunks followed by an
  // validated manifest. Chunks alone never change a projection. The native
  // projector accepts only versioned, typed rows from its domain-table allowlist;
  // device identity, the local credential vault and chat presentation stay local.
  | DomainEventEnvelope<"backup.restoreChunk", { restoreId: Id; index: number; data: string }>
  | DomainEventEnvelope<"backup.restored", { restoreId: Id; format: 1; chunks: number; sha256: string }>
  // --- Books -------------------------------------------------------------
  | DomainEventEnvelope<
      "book.imported",
      {
        bookId: Id;
        title: string;
        author?: string;
        format: BookFormat;
        /** Original import file name (reader rebuilds the File from it). */
        fileName: string;
        mimeType?: string;
        /** Original file size in bytes. */
        fileSize: number;
        /** Blob key of the original source file (no format conversion). */
        sourceBlobKey: string;
        /** Content hash for reliable duplicate-import detection. */
        sourceSha256?: string;
        /**
         * Where a folder import found the file: the picked folder's name and
         * the path below it, `/`-separated (`Books/Sci-fi/Dune.epub`). Never an
         * absolute device path. Absent for single-file imports — additive field.
         */
        sourcePath?: string;
        /**
         * Whether the title/author still wait on the reading engine (every
         * PDF, RAR comics, containers the native extractor could not parse):
         * `book.metadataSettled` closes a `deferred` one. Absent on imports
         * that predate it — additive field.
         */
        metadataStatus?: "deferred" | "settled";
      }
    >
  /**
   * A user (or the agent on their behalf, or the engine filling in a title)
   * edited the book. `fields` sets the user's value of descriptive fields
   * (`null` = explicitly empty), `reset` drops them so the field resolves
   * from the file and providers again (docs/features/book-metadata.md).
   */
  | DomainEventEnvelope<
      "book.metadataEdited",
      { bookId: Id; title?: string; author?: string; fields?: Record<string, unknown>; reset?: string[] }
    >
  /**
   * The book file's descriptive fields, replacing the previous file values as
   * a whole. `version` is the extractor generation (METADATA_EXTRACTOR_VERSION).
   */
  | DomainEventEnvelope<"book.metadataExtracted", { bookId: Id; fields: MetadataFields; version: number }>
  /** One metadata provider's values for a book, replacing its previous ones as a whole. */
  | DomainEventEnvelope<"book.metadataProvided", { bookId: Id; providerId: string; fields: MetadataFields }>
  /** Tags added to / removed from a book; a tag is identified by its normalized name. */
  | DomainEventEnvelope<"book.tagsChanged", { bookId: Id; add?: string[]; remove?: string[] }>
  /** A tag renamed on every book; a name that already exists absorbs it. */
  | DomainEventEnvelope<"tag.renamed", { from: string; to: string }>
  /** A tag taken off every book. */
  | DomainEventEnvelope<"tag.removed", { name: string }>
  /** The user's own rating: 0.5 to 5 stars in half stars, or null to clear. */
  | DomainEventEnvelope<"book.rated", { bookId: Id; rating: number | null }>
  /**
   * The reading engine finished its metadata pass for a book imported with
   * `metadataStatus: "deferred"`, whether or not it found anything to edit
   * (a `book.metadataEdited` carries what it found). Host bookkeeping only.
   */
  | DomainEventEnvelope<"book.metadataSettled", { bookId: Id }>
  | DomainEventEnvelope<"book.coverExtracted", { bookId: Id; status: CoverStatus; coverBlobKey?: string }>
  /**
   * The reader's own cover for a book: one of its `cover:<bookId>:<sha256>`
   * image blobs, or null to go back to the automatic cover (the file's, else
   * a metadata provider's). Committed natively with the image's bytes.
   */
  | DomainEventEnvelope<"book.coverChosen", { bookId: Id; coverBlobKey: string | null }>
  /**
   * What a metadata provider found for the book's cover: one of its
   * `cover:<bookId>:<sha256>` images, or null when it found none (clearing
   * its earlier one). Shown only below the reader's and the file's.
   */
  | DomainEventEnvelope<"book.coverProvided", { bookId: Id; providerId: string; coverBlobKey: string | null }>
  /**
   * 章节读毕提炼（book_memory 投影的原料）：读者读完一章后，后台管线从
   * 该章文本提炼出的摘要与人物名录。像 coverExtracted 一样，这是"记录一个
   * 派生事实"——LLM 产物不可确定性重算，所以入事件而非只入投影；投影表
   * chapter_digests 可从事件流完整重建。名字必须按本书文本原样拼写——
   * 这是版本保真（译名、称呼）的数据源。digestVersion 升版意味着提炼
   * 管线换代，旧摘要可被同章新事件整体覆盖。
   */
  | DomainEventEnvelope<
      "book.chapterDigested",
      {
        bookId: Id;
        contentVersion?: string;
        chapterIndex: number;
        chapterHref?: string;
        /** 一两句话的章节纪要，严格来自该章文本。 */
        summary: string;
        /** 该章出场人物；name/aliases 按本书文本原样拼写。 */
        characters: Array<{ name: string; aliases?: string[]; note?: string }>;
        /**
         * 该章确立的人物关系边（digestVersion 2 起）。from/to 引用
         * characters 的 name；确立章节即本事件的 chapterIndex——叙事图
         * 的剧透切片靠它。
         */
        relations?: Array<{ from: string; kind: string; to: string; note?: string }>;
        digestVersion: number;
        /**
         * 提炼口径（narrative 抽人物图 / expository 抽概念图）；缺省 =
         * narrative（口径分流之前的旧事件）。
         */
        flavor?: "narrative" | "expository";
        model?: string;
      }
    >
  /**
   * 叙事性分类：空闲管线从书名/目录/正文样本判定这本书是叙事作品还是
   * 说明文类；spoilerSensitive 单独决定是否保护情节揭晓。与 chapterDigested 同理，
   * LLM 判定不可确定性重算——入事件流，投影落 books.narrativity。
   * New automatic verdicts set onlyIfUnclassified; the current projector
   * preserves an existing classification on replay. Legacy unmarked events
   * remain unconditional, and older projectors do not enforce this guard.
   */
  | DomainEventEnvelope<
      "book.narrativityClassified",
      {
        bookId: Id;
        narrativity: "narrative" | "expository";
        spoilerSensitive?: boolean;
        model?: string;
        onlyIfUnclassified?: true;
      }
    >
  /**
   * The reader turned a book's spoiler protection on or off (by telling the
   * assistant). Their word is final: it sets `books.spoiler_sensitive` and
   * nothing else, and an automatic verdict only fills a flag that is unset.
   */
  | DomainEventEnvelope<"book.spoilerProtectionSet", { bookId: Id; spoilerSensitive: boolean }>
  /**
   * Two book records turned out to be the same content (matching source
   * sha256 — e.g. the same file imported independently on two devices).
   * Everything the merged record accrued (annotations, reading time,
   * progress) folds into the keeper, and later events addressed to the
   * merged id re-route through the alias table. `keepId` is chosen
   * deterministically (earliest import, then smallest id), so concurrent
   * detection on two devices emits identical, idempotent merges.
   */
  | DomainEventEnvelope<"book.merged", { keepId: Id; mergedId: Id }>
  /** Drives books.last_opened_at; emitted when a book is opened in the reader. */
  | DomainEventEnvelope<"book.opened", { bookId: Id }>
  | DomainEventEnvelope<"book.starred", { bookId: Id; starred: boolean }>
  /**
   * The reader DECLARED the book finished, which is not the same fact as the
   * position reaching the end: a book can be finished with pages skipped, and
   * arriving at 100% finishes it only until the reader says otherwise.
   * `book.progressed` carries a derived status; this carries the user's own.
   */
  | DomainEventEnvelope<"book.finished", { bookId: Id; finished: boolean }>
  | DomainEventEnvelope<"book.removed", { bookId: Id }>
  /** A reader kept a book another device removed: the removals before it are void. */
  | DomainEventEnvelope<"book.restored", { bookId: Id }>
  // --- Collections (set semantics → reconstructable as many-to-many later) -
  | DomainEventEnvelope<"collection.created", { collectionId: Id; name: string }>
  | DomainEventEnvelope<"collection.renamed", { collectionId: Id; name: string }>
  | DomainEventEnvelope<"collection.opened", { collectionId: Id }>
  | DomainEventEnvelope<"collection.removed", { collectionId: Id }>
  | DomainEventEnvelope<"book.addedToCollection", { bookId: Id; collectionId: Id }>
  | DomainEventEnvelope<"book.removedFromCollection", { bookId: Id; collectionId: Id }>
  // --- User fonts (imported font files; the registry syncs, bytes ride the blob)
  /**
   * A font file the user imported into the app — how mobile gets custom
   * fonts (mobile platforms cannot enumerate installed families). `fontId`
   * is the file's content hash: the same file imported on two devices is
   * the same font, so concurrent imports converge on one row and replay is
   * idempotent. `name` is the family/display name parsed from the font's
   * name table — never the file name. Applying the event also leaves a
   * `blob_objects` manifest row for `blobKey`, so a fresh device learns the
   * bytes exist before they arrive.
   */
  | DomainEventEnvelope<
      "userFont.imported",
      {
        fontId: Id;
        name: string;
        format: UserFontFormat;
        /** Original picked file name (display secondary/diagnostics). */
        fileName: string;
        mimeType: string;
        byteSize: number;
        sha256: string;
        /** Blob key of the font bytes (`userfont:<sha256>`). */
        blobKey: string;
        /** OS/2 usWeightClass of the default instance (100–900). */
        weight: number;
        /** Variable fonts: the fvar `wght` axis upper bound, when present (null or absent otherwise). */
        weightMax?: number | null;
        italic: boolean;
      }
    >
  /**
   * The user removed an imported font. `blobKey` rides along so the log
   * stays self-contained even though the cleanup trigger captures the same
   * key from the deleted projection row.
   */
  | DomainEventEnvelope<"userFont.removed", { fontId: Id; blobKey: string }>
  // --- Reading facts (book aggregate; the shelf domain's stats face) ------
  // Renamed from `reading.progressed` / `reading.timeRecorded` when the
  // reading domain folded into shelf (schema migration 11 rewrote the log).
  | DomainEventEnvelope<
      "book.progressed",
      {
        bookId: Id;
        /** Format-neutral position (EPUB CFI or PDF locator). */
        locator: string;
        chapterHref?: string;
        currentLocation?: number;
        totalLocations?: number;
        progressPercent?: number;
        status?: ReadingStatus;
      }
    >
  /**
   * Active reading time; `ms` is a duration, `atEpochMs` the local instant.
   * `localDay` (YYYY-MM-DD) and `localHour` (0-23) are stamped at RECORD time
   * in the recording device's timezone: the reading_time_daily/hourly
   * projections bucket by local day, and deriving the bucket at replay time
   * from `atEpochMs` would shift history when a rebuild runs in a different
   * timezone.
   */
  | DomainEventEnvelope<
      "book.timeRecorded",
      {
        bookId: Id;
        ms: number;
        atEpochMs: number;
        localDay: string;
        localHour: number;
      }
    >
  /**
   * One closed reading session bucket: the time read AND the position
   * reached, observed at `endedAt`. Reading is modelled as sessions (one
   * event per book per local hour, closed by the hour rolling over, the book
   * or app closing, or a pause), so neither page turns nor ticks reach the
   * log. `progress` is the position's own state — the LAST one observed in
   * the bucket, back or forward; the projection keeps the LATEST OBSERVATION
   * (`progress.observedAt`) across devices, never the latest event or the
   * furthest page — a session that closes late on one device cannot
   * overwrite a newer position from another, and a reader who turns back
   * reopens where they turned back to. Supersedes `book.progressed` +
   * `book.timeRecorded`, which remain replayable.
   */
  | DomainEventEnvelope<
      "book.sessionRecorded",
      {
        bookId: Id;
        ms: number;
        startedAt: number;
        endedAt: number;
        localDay: string;
        localHour: number;
        progress?: {
          /** When this position was observed — a page turn's time, never a
           *  tick's. Defaults to `endedAt` when absent. The wall part of a
           *  hybrid logical clock reading, never behind anything the
           *  observing device's log held at the time. */
          observedAt?: number;
          /** That reading's counter: orders two observations of the same
           *  `observedAt`, so a turn made after seeing a peer's page wins even
           *  when this device's clock lags the peer's. Absent on events
           *  recorded before it existed, which order below any counted
           *  reading of the same millisecond. */
          observedCounter?: number;
          locator: string;
          chapterHref?: string;
          currentLocation?: number;
          totalLocations?: number;
          progressPercent?: number;
          status?: ReadingStatus;
          /** The reading mode's resting unit at this observation, so the
           *  mode resumes in step with the position on every device. Null:
           *  observed with no resting unit (mode off). Absent: recorded by a
           *  build that predates the field — unknown. */
          readingMode?: ReadingModeResume | null;
        };
      }
    >
  // --- Annotations -------------------------------------------------------
  | DomainEventEnvelope<
      "highlight.created",
      {
        highlightId: Id;
        bookId: Id;
        range?: BookTextRange;
        /** Range anchor; may be absent for unanchorable formats (some PDFs). */
        anchor?: string;
        chapterHref?: string;
        text: string;
        color?: HighlightColor;
        style?: HighlightStyle;
        /**
         * When the annotation was made, for one imported from another reading
         * app (docs/features/annotation-import.md); the projection takes it
         * when it is a UTC `toISOString` timestamp no later than the event.
         */
        createdAt?: IsoDate;
      }
    >
  | DomainEventEnvelope<"highlight.recolored", { highlightId: Id; color: HighlightColor; style?: HighlightStyle }>
  | DomainEventEnvelope<"highlight.removed", { highlightId: Id }>
  | DomainEventEnvelope<
      "note.created",
      {
        noteId: Id;
        bookId: Id;
        range?: BookTextRange;
        highlightId?: Id;
        anchor?: string;
        chapterHref?: string;
        quotedText?: string;
        body: string;
        /**
         * When the annotation was made, for one imported from another reading
         * app (docs/features/annotation-import.md); the projection takes it
         * when it is a UTC `toISOString` timestamp no later than the event.
         */
        createdAt?: IsoDate;
      }
    >
  | DomainEventEnvelope<"note.updated", { noteId: Id; body: string }>
  | DomainEventEnvelope<"note.removed", { noteId: Id }>
  /**
   * A question asked in the book thread leaves a passive trace anchored at the
   * selection or reading position (docs/architecture/agent-architecture.md). Written by
   * the agent runtime, not the user.
   */
  | DomainEventEnvelope<"ask.recorded", { askId: Id; bookId: Id; anchor?: string; chapterHref?: string; text: string }>
  | DomainEventEnvelope<"ask.removed", { askId: Id }>
  // --- Bookmarks (named reading targets; see bookmarks.ts) ----------------
  // Every event carries `bookId` so change routing and book merges reach it
  // without a lookup.
  | DomainEventEnvelope<
      "bookmark.created",
      {
        bookmarkId: Id;
        bookId: Id;
        name: string;
        kind: BookmarkKind;
        target: BookmarkTarget;
        /** The section it was made in; optional (the notes list groups by it). */
        chapterHref?: string;
      }
    >
  | DomainEventEnvelope<"bookmark.renamed", { bookmarkId: Id; bookId: Id; name: string }>
  | DomainEventEnvelope<"bookmark.removed", { bookmarkId: Id; bookId: Id }>
  // --- Plugin documents that sync (a manifest's `syncedCollections`) -----
  // Minted by the store inside the plugin's own write
  // (crates/store/src/storage/plugin_docs_sync.rs), never by the web side.
  | DomainEventEnvelope<
      "pluginDocument.put",
      {
        pluginId: string;
        collection: string;
        /** The document's id, unique within its collection. */
        id: string;
        /** The document's JSON text, byte for byte as the plugin wrote it. */
        json: string;
        bookId?: Id;
        anchor?: string;
      }
    >
  | DomainEventEnvelope<"pluginDocument.removed", { pluginId: string; collection: string; id: string }>
  // --- Reminders (system notifications and alarms; see reminders.ts) -----
  // `created` / `updated` carry the whole editable shape; device-local
  // delivery state is never an event.
  | DomainEventEnvelope<"reminder.created", { reminderId: Id } & ReminderFields>
  | DomainEventEnvelope<"reminder.updated", { reminderId: Id } & ReminderFields>
  | DomainEventEnvelope<"reminder.enabledSet", { reminderId: Id; enabled: boolean }>
  | DomainEventEnvelope<"reminder.removed", { reminderId: Id }>
  // --- AI conversation (book threads + user-created global threads) ------
  | DomainEventEnvelope<
      "aiConversation.started",
      /** `bookId` absent on global (Context page) threads — additive change. */
      { conversationId: Id; bookId?: Id; title?: string }
    >
  | DomainEventEnvelope<
      "aiMessage.appended",
      {
        messageId: Id;
        conversationId: Id;
        role: "user" | "assistant";
        seq: number;
        content: string;
        model?: string;
        /**
         * Where the reader was when asking (a book conversation's user turns;
         * Conversations 1.8): the chapter a question without a passage
         * belongs to, as the reader's chapter href.
         */
        chapterHref?: string;
        /**
         * The question an assistant message answers (Conversations 1.9). In a
         * transcript two devices wrote at the same time it keeps the two
         * together; without its question the answer is no part of it.
         */
        questionId?: Id;
        attachments?: Array<
          | {
              attachmentId: Id;
              kind?: "selection";
              text: string;
              anchor?: string;
              chapterHref?: string;
            }
          | { attachmentId: Id; kind: "image"; cacheKey: string; name: string }
          /** Words of the reply `messageId` the question quotes (Conversations 1.8). */
          | { attachmentId: Id; kind: "quote"; text: string; messageId: Id }
        >;
      }
    >
  /**
   * A message left the transcript (retry/regenerate truncation). Without it,
   * replaying `aiMessage.appended` would resurrect truncated turns.
   */
  | DomainEventEnvelope<"aiMessage.removed", { messageId: Id; conversationId: Id }>
  | DomainEventEnvelope<"aiConversation.cleared", { conversationId: Id }>
  /**
   * The reader marked words of a message (Conversations 1.8) — the reader's
   * own emphasis inside the conversation, never one of the book's marks.
   * `quote` is the marked text, `prefix` and `suffix` the text either side
   * (at most 64 characters each), and `start` where the quote began in the
   * message's text, a hint when the same words occur more than once.
   * `style` is absent for a highlight. The mark goes with its message (`aiMessage.removed`) or a clear.
   */
  | DomainEventEnvelope<
      "aiMessage.marked",
      {
        markId: Id;
        conversationId: Id;
        messageId: Id;
        quote: string;
        prefix: string;
        suffix: string;
        start: number;
        color: HighlightColor;
        style?: HighlightStyle;
      }
    >
  /** The reader recolored a mark, or turned it from a highlight to an underline or back (Conversations 1.8). */
  | DomainEventEnvelope<
      "aiMessage.markChanged",
      { markId: Id; conversationId: Id; messageId: Id; color: HighlightColor; style: HighlightStyle }
    >
  | DomainEventEnvelope<"aiMessage.unmarked", { markId: Id; conversationId: Id; messageId: Id }>
  /**
   * A global thread's short title, written by the agent after its first
   * exchange. It names the history beginning with `messageId` (the first user
   * message): it lands only while that message is in the thread, and a clear
   * resets it. Naming a thread is not activity.
   */
  | DomainEventEnvelope<"aiConversation.titled", { conversationId: Id; title: string; messageId: Id }>
  // --- Profile + memory ------------------------------------------------
  /**
   * Retired: nothing records it any more and the store ignores it. Logs and
   * devices from before 2027 still carry it, so its name stays taken.
   */
  | DomainEventEnvelope<"context.bundlePublished", Record<string, unknown>>
  | DomainEventEnvelope<"profile.onboarded", import("./onboarding").OnboardingChange>
  | DomainEventEnvelope<
      "profile.updated",
      { displayName?: string | null; summary?: string | null; traits?: Record<string, unknown> }
    >
  | DomainEventEnvelope<"entity.resolved", { entityId: Id; kind: string; canonicalName: string; aliases?: string[] }>
  | DomainEventEnvelope<"entity.merged", { keepId: Id; mergedId: Id }>
  | DomainEventEnvelope<
      "memory.promoted",
      {
        memoryId: Id;
        kind: string;
        /** "global" added for the agent's cross-book scope — additive change. */
        scope?: "user" | "global" | "book" | "entity" | "conversation";
        bookId?: Id;
        entityId?: Id;
        subject?: string;
        content: string;
        importance?: number;
        confidence?: number;
        evidence?: Array<{
          sourceKind: string;
          sourceId: Id;
          quote?: string;
          weight?: number;
        }>;
      }
    >
  | DomainEventEnvelope<
      "memory.revised",
      {
        memoryId: Id;
        content?: string;
        importance?: number;
        confidence?: number;
        /** Scope promotion (e.g. book → user) — additive field. */
        scope?: "user" | "global" | "book" | "entity" | "conversation";
        /** Set alongside scope "book". */
        bookId?: Id;
        /** Absolute evidence count after a reinforcement — additive field. */
        evidenceCount?: number;
      }
    >
  | DomainEventEnvelope<
      "memory.superseded",
      /** `bySupersedingId` optional: a supersession may have no single winner. */
      { memoryId: Id; bySupersedingId?: Id }
    >
  | DomainEventEnvelope<"memory.feedback", { memoryId: Id; signal: MemoryFeedbackSignal; note?: string }>
  | DomainEventEnvelope<"memory.forgotten", { memoryId: Id; reason: "decay" | "user" }>
  // --- Roaming preferences ------------------------------------------------
  /**
   * A device-roaming preference changed. `key` is the preference namespace
   * (the same `read-aware-*` key its device-local KV copy uses), `value` the
   * whole settings object for that namespace — coarse on purpose: one event
   * per save keeps last-writer-wins at the granularity users actually edit.
   * Only ALLOWLISTED namespaces roam (platform/roaming-preferences.ts);
   * device-local config (OS integration, shortcuts, secrets) never appears
   * here.
   */
  | DomainEventEnvelope<"preference.changed", { key: string; value: unknown }>;

export type DomainEventType = DomainEvent["type"];
