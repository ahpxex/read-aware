/**
 * The desktop shell's atomic transactions and saved jobs, answered over IPC
 * for tests that drive them as a plugin or the agent does. It keeps what the
 * commands themselves keep: which revision each book, document and setting is
 * at, the receipts, and each job's checkpoint. A commit names what it expects
 * and either lands whole or is refused, and a repeated identity answers its
 * first receipt, which is the contract the callers are written against
 * (`crates/store` `atomic_commit.rs` and `durable_jobs.rs`, whose own tests
 * cover the storage). `commits` holds what was sent, as it was sent.
 */
import type { LibraryBookRow } from "@/features/library/lib/library-types";
import type { DurableJobRecord, DurableJobState } from "@/platform/durable-jobs";
import type { AtomicDocumentBytes, AtomicHostPlan, AtomicJournalRecord } from "@/platform/atomic-commit";
import type { EventRowWire } from "@/platform/domain-events";
import { libraryBookRow } from "@tests/fixtures/native-rows";
import { LostReply, type NativeShell } from "./native-shell";

export type AtomicCommitInput = Omit<AtomicHostPlan, "events"> & { events: EventRowWire[] };
type DocumentRow = {
  id: string;
  json: string;
  bookId: string | null;
  anchor: string | null;
  updatedAt: string;
  revision: string;
};

const at = "2026-12-01T10:00:00.000Z";
const hex = (n: number, length: number) => n.toString(16).padStart(length, "0");

export function answerAtomicStore(native: NativeShell) {
  const books = new Map<string, LibraryBookRow>();
  const bookRevisions = new Map<string, number>();
  const documents = new Map<string, DocumentRow>();
  /** The local settings as stored: what the app wrote, or what a test says another process did. */
  const settings = new Map<string, string | null>();
  const receipts = new Map<string, { request: string; record: AtomicJournalRecord }>();
  const commits: AtomicCommitInput[] = [];
  let revision = 0;
  const controls = {
    /** The next commit runs and its reply never arrives. */
    loseReply: false,
    /** So many commits are refused because another process took their event stamps. */
    stampsTaken: 0,
    /** Runs as a commit reaches the store, before anything is decided. */
    arriving: undefined as undefined | ((input: AtomicCommitInput) => void | Promise<void>),
  };
  const docKey = (pluginId: string, collection: string, id: string) => `${pluginId}/${collection}/${id}`;
  const bookRevision = (id: string) => hex(bookRevisions.get(id) ?? 0, 64);

  const store = {
    commits,
    controls,
    books,
    documents,
    settings,
    addBook(id: string, patch: Partial<LibraryBookRow> = {}) {
      books.set(id, libraryBookRow(id, patch));
      bookRevisions.set(id, ++revision);
    },
    /** Someone else edits the book: its revision moves on. */
    touchBook: (id: string) => void bookRevisions.set(id, ++revision),
    putDocument(
      pluginId: string,
      collection: string,
      id: string,
      data: unknown,
      patch: { bookId?: string | null; anchor?: string | null } = {},
    ) {
      const row: DocumentRow = {
        id,
        json: JSON.stringify(data),
        bookId: null,
        anchor: null,
        ...patch,
        updatedAt: at,
        revision: hex(++revision, 32),
      };
      documents.set(docKey(pluginId, collection, id), row);
      return row.revision;
    },
    document: (pluginId: string, collection: string, id: string) =>
      documents.get(docKey(pluginId, collection, id)) ?? null,
    receiptIds: () => [...receipts.values()].map((entry) => entry.record.id),
  };

  const apply = async ({ input }: { input: AtomicCommitInput }) => {
    commits.push(structuredClone(input));
    await controls.arriving?.(input);
    const key = `${input.journal.owner} ${input.journal.id}`;
    const request = JSON.stringify(input);
    const known = receipts.get(key);
    if (known) {
      if (known.request !== request)
        throw { code: "transaction/invalid-operation", message: "identity used for different operations" };
      return known.record.receipt;
    }
    if (controls.stampsTaken > 0) {
      controls.stampsTaken -= 1;
      throw { code: "event/hlc-conflict", message: "another event already holds this HLC stamp" };
    }
    const moved = input.guards.findIndex((guard) => guard.revision !== bookRevision(guard.aggregateId));
    if (moved >= 0) return { status: "conflict", domain: "events", index: moved };
    const changed = [...input.settings, ...(input.settingGuards ?? [])].findIndex(
      (setting) => (settings.get(setting.key) ?? null) !== setting.expected,
    );
    if (changed >= 0) return { status: "conflict", domain: "settings", index: changed };
    for (const [index, group] of input.documents.entries())
      for (const change of group.changes)
        if (
          (documents.get(docKey(group.pluginId, change.collection, change.id))?.revision ?? null) !==
          change.expectedRevision
        )
          return { status: "conflict", domain: "documents", index };

    for (const event of input.events) {
      if (event.type !== "book.metadataEdited") continue;
      const { bookId, ...patch } = event.payload as { bookId: string; title?: string; author?: string };
      books.set(bookId, { ...books.get(bookId)!, ...patch });
      bookRevisions.set(bookId, ++revision);
    }
    for (const setting of input.settings) settings.set(setting.key, setting.value);
    const written = (pluginId: string, change: AtomicDocumentBytes): string | null => {
      const target = docKey(pluginId, change.collection, change.id);
      if (change.kind === "delete") documents.delete(target);
      if (change.kind === "put")
        documents.set(target, {
          id: change.id,
          json: change.json,
          bookId: change.bookId ?? null,
          anchor: change.anchor ?? null,
          updatedAt: at,
          revision: hex(++revision, 32),
        });
      return documents.get(target)?.revision ?? null;
    };
    const receipt = {
      status: "applied" as const,
      events: { appended: input.events.length, applied: input.events.length },
      documents: input.documents.map((group) => ({
        status: "applied" as const,
        documents: group.changes.map((change) => ({
          collection: change.collection,
          id: change.id,
          revision: written(group.pluginId, change),
        })),
      })),
    };
    receipts.set(key, {
      request,
      record: {
        id: input.journal.id,
        metadata: structuredClone(input.journal.metadata),
        receipt,
        revisions: input.guards.map((guard) => ({ ...guard, revision: bookRevision(guard.aggregateId) })),
      },
    });
    if (controls.loseReply) {
      controls.loseReply = false;
      throw new LostReply("the window reloaded before the reply");
    }
    return receipt;
  };

  native
    .answer("set_kv_batch", ({ entries }: { entries: [string, string | null][] }) => {
      for (const [key, value] of entries) settings.set(key, value);
      return null;
    })
    .answer("library_get_book", ({ id }: { id: string }) => books.get(id) ?? null)
    .answer("atomic_aggregate_revisions", ({ aggregates }: { aggregates: [string, string][] }) =>
      aggregates.map(([, id]) => bookRevision(id)),
    )
    .answer(
      "plugin_docs_get",
      ({ pluginId, collection, id }: { pluginId: string; collection: string; id: string }) =>
        documents.get(docKey(pluginId, collection, id)) ?? null,
    )
    // What the host itself keeps for a plugin, such as its text task history.
    .answer(
      "plugin_docs_put",
      (args: { pluginId: string; collection: string; id: string; json: string; bookId?: string; anchor?: string }) => {
        store.putDocument(args.pluginId, args.collection, args.id, JSON.parse(args.json), {
          bookId: args.bookId ?? null,
          anchor: args.anchor ?? null,
        });
        return null;
      },
    )
    .answer("atomic_commit", apply)
    .answer(
      "atomic_receipt_get",
      ({ owner, id }: { owner: string; id: string }) => receipts.get(`${owner} ${id}`)?.record ?? null,
    );
  return store;
}
export type AtomicStore = ReturnType<typeof answerAtomicStore>;

export function answerDurableJobs(native: NativeShell) {
  const jobs = new Map<string, DurableJobRecord>();
  let revision = 0;
  const controls = {
    /** Runs as a checkpoint reaches the store; a throw refuses it. */
    checkpointing: undefined as undefined | ((state: DurableJobState) => void | Promise<void>),
  };
  const own = (owner: string, id: string) => {
    const job = jobs.get(id);
    return job?.owner === owner ? job : null;
  };
  native
    .answer(
      "durable_job_create",
      ({ owner, id, plan, source }: { owner: string; id: string; plan: DurableJobRecord["plan"]; source: never }) => {
        const record: DurableJobRecord = {
          owner,
          id,
          plan,
          state: {
            ...(source ? { source } : {}),
            status: "queued",
            nextStep: 0,
            attempt: null,
            results: [],
            errorCode: null,
          },
          revision: hex(++revision, 32),
          createdAt: at,
          updatedAt: at,
        };
        jobs.set(id, record);
        return record;
      },
    )
    .answer("durable_job_get", ({ owner, id }: { owner: string; id: string }) => own(owner, id))
    .answer("durable_job_list", ({ owner, offset, limit }: { owner: string; offset: number; limit: number }) =>
      [...jobs.values()].filter((job) => job.owner === owner).slice(offset, offset + limit),
    )
    .answer(
      "durable_job_checkpoint",
      async (args: { owner: string; id: string; expectedRevision: string; state: DurableJobState }) => {
        await controls.checkpointing?.(args.state);
        const job = own(args.owner, args.id);
        if (!job) throw { code: "jobs/not-found", message: "no such job" };
        if (job.revision !== args.expectedRevision) throw { code: "jobs/conflict", message: "checkpoint moved on" };
        const next = { ...job, state: args.state, revision: hex(++revision, 32) };
        jobs.set(args.id, next);
        return next;
      },
    );
  return {
    jobs,
    controls,
    /** The job as it is stored now. */
    job: (id: string) => jobs.get(id)!,
    /** A job left behind by an earlier run of the app. */
    leave(owner: string, id: string, plan: DurableJobRecord["plan"], state: Partial<DurableJobState> = {}) {
      jobs.set(id, {
        owner,
        id,
        plan,
        state: { status: "running", nextStep: 0, attempt: null, results: [], errorCode: null, ...state },
        revision: hex(++revision, 32),
        createdAt: at,
        updatedAt: at,
      });
    },
  };
}
