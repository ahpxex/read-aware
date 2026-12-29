/**
 * One engine's hold on the connection it was built for.
 *
 * A cycle reads the credentials, talks to the relay and writes down what came
 * of it, and it is not cancelled when the reader signs in to another account:
 * a request can take minutes. Left alone, it would go on with the new
 * account's session and the old one's key, or record the old mailbox's answers
 * as the new one's (specs/sync/connection.qnt). So everything an engine reads
 * and writes on this device goes through its lease, and a change of connection
 * ends the lease before it stores anything.
 */
import { AppError } from "@read-aware/core";

/** The connection this work ran on has ended: nobody is waiting for its result,
 *  and it says nothing about the connection there is now. */
export class SyncConnectionEndedError extends AppError {
  constructor(cause?: unknown) {
    super("plugin/cancelled", "The sync connection this work ran on has ended", { cause });
    this.name = "SyncConnectionEndedError";
  }
}

/** Bytes are ruled out first: listing the members of a file's part makes a value
 *  of every byte, and froze the app for seconds per part. */
const holdsCalls = (value: unknown): value is object =>
  typeof value === "object" &&
  value !== null &&
  !Array.isArray(value) &&
  !ArrayBuffer.isView(value) &&
  Object.values(value).some((member) => typeof member === "function");

export class ConnectionLease {
  private over = false;
  private readonly underWay = new Set<Promise<unknown>>();

  get ended(): boolean {
    return this.over;
  }

  /** Read something of the connection's (a credential), while it lasts. */
  read<T>(value: () => T): T {
    if (this.over) throw new SyncConnectionEndedError();
    return value();
  }

  /** Run one call that reads or writes this device's store. */
  async run<T>(call: () => Promise<T>): Promise<T> {
    const work = this.read(call);
    this.underWay.add(work);
    try {
      return await work;
    } finally {
      this.underWay.delete(work);
    }
  }

  /** `api` with every call through this lease, and so the calls of what a call
   *  returns (a download that is written part by part). */
  guard<T extends object>(api: T): T {
    const guarded = { ...api } as Record<string, unknown>;
    for (const [name, member] of Object.entries(api)) {
      if (typeof member !== "function") continue;
      guarded[name] = async (...args: unknown[]) => {
        const result: unknown = await this.run(async () => Reflect.apply(member, api, args));
        return holdsCalls(result) ? this.guard(result) : result;
      };
    }
    return guarded as T;
  }

  /** Refuse every later call, and wait for those under way: they were made for
   *  the connection that still stood. */
  async end(): Promise<void> {
    this.over = true;
    // Each caller has its own call's failure; only the end of them matters here.
    await Promise.allSettled([...this.underWay]);
  }
}
