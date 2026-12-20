import { describe, expect, test } from "bun:test";
import {
  ERR_SYNC_FILE_TOO_LARGE,
  ERR_SYNC_NETWORK,
  ERR_SYNC_QUOTA,
  ERR_SYNC_RECORD_QUOTA,
  ERR_SYNC_REQUEST_TOO_LARGE,
  errorCode,
  isRetryable,
} from "@read-aware/core";
import { classifySyncError } from "./classify-sync-error";
import { createRelayClient, RelayError } from "./relay-client";

/** A client whose relay answers every request with this status and body. */
function answering(status: number, body: unknown, headers: Record<string, string> = {}) {
  return createRelayClient({
    baseUrl: "https://relay.test",
    session: () => "session",
    fetchFn: (async () =>
      new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json", ...headers },
      })) as unknown as typeof fetch,
  });
}

async function refusal(status: number, body: unknown, headers: Record<string, string> = {}): Promise<RelayError> {
  const error = await answering(status, body, headers)
    .putBlob("bookfile:b1", new Uint8Array(4))
    .then(
      () => null,
      (thrown: unknown) => thrown,
    );
  expect(error).toBeInstanceOf(RelayError);
  return error as RelayError;
}

describe("relay error bodies", () => {
  test("a coded quota refusal carries the app's quota code", async () => {
    const error = await refusal(413, {
      error: "account blob quota exceeded",
      code: "relay/blob-quota-exceeded",
    });
    expect(error.status).toBe(413);
    expect(error.relayCode).toBe("relay/blob-quota-exceeded");
    expect(errorCode(error)).toBe(ERR_SYNC_QUOTA);
    expect(error.message).toBe("relay 413: account blob quota exceeded");
  });

  test("a full reading-data ceiling carries its own code, apart from the file storage quota", async () => {
    const error = await refusal(413, {
      error: "account blob quota for reading data exceeded",
      code: "relay/record-quota-exceeded",
    });
    expect(error.relayCode).toBe("relay/record-quota-exceeded");
    expect(errorCode(error)).toBe(ERR_SYNC_RECORD_QUOTA);
    expect(classifySyncError(error)).toBe(ERR_SYNC_RECORD_QUOTA);
    expect(isRetryable(error)).toBe(false);
  });

  test("per-file and per-part size refusals read as file-too-large", async () => {
    for (const code of ["relay/blob-too-large", "relay/blob-part-too-large"]) {
      expect(errorCode(await refusal(413, { error: "too big", code }))).toBe(ERR_SYNC_FILE_TOO_LARGE);
    }
  });

  test("an uncoded body (an older relay) or an unknown code sets no code", async () => {
    const old = await refusal(413, { error: "account blob quota exceeded" });
    expect(old.relayCode).toBeUndefined();
    expect(errorCode(old)).toBeUndefined();
    const newer = await refusal(413, { error: "x", code: "relay/some-future-limit" });
    expect(newer.relayCode).toBeUndefined();
    expect(errorCode(newer)).toBeUndefined();
  });

  test("a relay code without app meaning keeps only its status", async () => {
    const error = await refusal(429, { error: "slow down", code: "relay/rate-limited" });
    expect(error.relayCode).toBe("relay/rate-limited");
    expect(errorCode(error)).toBeUndefined();
    expect(error.retryAfterMs).toBeNull();
  });

  test("a Retry-After in seconds rides on the error for the scheduler", async () => {
    const error = await refusal(429, { error: "slow down", code: "relay/rate-limited" }, { "retry-after": "60" });
    expect(error.retryAfterMs).toBe(60_000);
    // The HTTP-date form is not one the relay sends; it is ignored, not misread.
    const dated = await refusal(429, { error: "x" }, { "retry-after": "Wed, 21 Oct 2026 07:28:00 GMT" });
    expect(dated.retryAfterMs).toBeNull();
  });
});

describe("classifySyncError on relay 413s", () => {
  test("quota codes read as quota; size-limit codes do not", () => {
    expect(classifySyncError(new RelayError(413, "full", "relay/event-quota-exceeded"))).toBe(ERR_SYNC_QUOTA);
    expect(classifySyncError(new RelayError(413, "big", "relay/batch-too-large"))).toBe(ERR_SYNC_REQUEST_TOO_LARGE);
    expect(classifySyncError(new RelayError(413, "big", "relay/event-too-large"))).toBe(ERR_SYNC_REQUEST_TOO_LARGE);
  });

  test("an uncoded 413 only suggests upgrading for an explicit quota refusal", () => {
    expect(classifySyncError(new RelayError(413, "account event quota exceeded"))).toBe(ERR_SYNC_QUOTA);
    expect(classifySyncError(new RelayError(413, "Payload Too Large"))).toBe(ERR_SYNC_REQUEST_TOO_LARGE);
  });
});

/** A fetch that never answers and ignores its abort signal — the worst case of
 *  a connection that died while the machine slept. */
const neverAnswers = (() => new Promise<Response>(() => {})) as unknown as typeof fetch;

/** How a relay call ended, without letting a hang hang the test. */
async function outcome(call: Promise<unknown>): Promise<unknown> {
  return call.then(
    () => "resolved",
    (error: unknown) => error,
  );
}

describe("relay request deadlines", () => {
  const timeouts = { responseMs: 40, stallMs: 40, minUploadBytesPerSecond: 1024 };

  test("a request the relay never answers fails as a retryable network error", async () => {
    const seen: AbortSignal[] = [];
    const client = createRelayClient({
      baseUrl: "https://relay.test",
      session: () => "session",
      timeouts,
      fetchFn: ((_url: string, init: RequestInit) => {
        if (init.signal) seen.push(init.signal);
        return new Promise<Response>(() => {});
      }) as unknown as typeof fetch,
    });
    const error = await outcome(client.pullEvents(0, 100));
    expect(errorCode(error)).toBe(ERR_SYNC_NETWORK);
    expect(isRetryable(error)).toBe(true);
    expect(classifySyncError(error)).toBe(ERR_SYNC_NETWORK);
    // The abandoned exchange is aborted, not left to hold the connection.
    expect(seen).toHaveLength(1);
    expect(seen[0].aborted).toBe(true);
  }, 2_000);

  test("the watch ticket and every small request share the response deadline", async () => {
    const client = createRelayClient({
      baseUrl: "https://relay.test",
      session: () => "s",
      timeouts,
      fetchFn: neverAnswers,
    });
    expect(errorCode(await outcome(client.watchTicket()))).toBe(ERR_SYNC_NETWORK);
    expect(errorCode(await outcome(client.headBlob("bookfile:b1")))).toBe(ERR_SYNC_NETWORK);
  }, 2_000);

  test("a response body that stops arriving fails instead of hanging the cycle", async () => {
    const client = createRelayClient({
      baseUrl: "https://relay.test",
      session: () => "session",
      timeouts,
      fetchFn: (async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              // One piece of the part, then silence: the socket died mid-download.
              controller.enqueue(new Uint8Array(16));
            },
          }),
          { status: 200, headers: { "content-type": "application/octet-stream" } },
        )) as unknown as typeof fetch,
    });
    const error = await outcome(client.getBlobPart("bookfile:b1", 0));
    expect(errorCode(error)).toBe(ERR_SYNC_NETWORK);
  }, 2_000);

  test("a steady download is not cut off by the stall deadline", async () => {
    const client = createRelayClient({
      baseUrl: "https://relay.test",
      session: () => "session",
      timeouts,
      fetchFn: (async () => {
        let sent = 0;
        return new Response(
          new ReadableStream<Uint8Array>({
            async pull(controller) {
              // Each piece arrives inside the stall window; the whole takes longer.
              await Bun.sleep(15);
              controller.enqueue(new Uint8Array(8).fill(sent));
              if (++sent === 8) controller.close();
            },
          }),
          { status: 200, headers: { "content-type": "application/octet-stream" } },
        );
      }) as unknown as typeof fetch,
    });
    const bytes = await client.getBlobPart("bookfile:b1", 0);
    expect(bytes.byteLength).toBe(64);
    expect(bytes[63]).toBe(7);
  }, 2_000);

  test("an upload's deadline grows with what it sends", async () => {
    // The relay answers 120 ms after the request: past the bare response
    // deadline, inside the allowance an upload of 256 bytes earns at 1 KiB/s.
    const slowRelay = (async () => {
      await Bun.sleep(120);
      return new Response(null, { status: 204 });
    }) as unknown as typeof fetch;
    const client = createRelayClient({
      baseUrl: "https://relay.test",
      session: () => "s",
      timeouts,
      fetchFn: slowRelay,
    });
    expect(await outcome(client.putBlobPart("bookfile:b1", 0, 2, new Uint8Array(256)))).toBe("resolved");
    expect(errorCode(await outcome(client.commitBlob("bookfile:b1", 2)))).toBe(ERR_SYNC_NETWORK);
  }, 2_000);

  test("an error body and the success path still read as before", async () => {
    const error = await refusal(429, { error: "slow down", code: "relay/rate-limited" }, { "retry-after": "5" });
    expect(error.retryAfterMs).toBe(5_000);
    const client = answering(200, { seqs: { e1: 4 } });
    expect(await client.pushEvents([])).toEqual({ e1: 4 });
  });
});

describe("resumable chunked uploads", () => {
  const UPLOAD = "0123456789abcdef0123456789abcdef";

  /** A client whose relay answers with `reply`, recording each request's method and URL. */
  function recording(reply: () => Response) {
    const requests: string[] = [];
    const client = createRelayClient({
      baseUrl: "https://relay.test",
      session: () => "session",
      fetchFn: (async (url: string, init: RequestInit) => {
        requests.push(`${init.method} ${url}`);
        return reply();
      }) as unknown as typeof fetch,
    });
    return { client, requests };
  }

  test("parts and the commit name their upload; without one the requests are as before", async () => {
    const { client, requests } = recording(
      () => new Response("{}", { status: 200, headers: { "content-type": "application/json" } }),
    );
    await client.putBlobPart("bookfile:b1", 1, 3, new Uint8Array(4), UPLOAD);
    await client.commitBlob("bookfile:b1", 3, UPLOAD);
    await client.putBlobPart("bookfile:b1", 1, 3, new Uint8Array(4));
    await client.commitBlob("bookfile:b1", 3);
    expect(requests).toEqual([
      `PUT https://relay.test/v1/blobs/bookfile%3Ab1?part=1&parts=3&upload=${UPLOAD}`,
      `PUT https://relay.test/v1/blobs/bookfile%3Ab1?commit=1&parts=3&upload=${UPLOAD}`,
      "PUT https://relay.test/v1/blobs/bookfile%3Ab1?part=1&parts=3",
      "PUT https://relay.test/v1/blobs/bookfile%3Ab1?commit=1&parts=3",
    ]);
  });

  test("the staging status reads the relay's count of the upload's parts", async () => {
    const { client, requests } = recording(
      () => new Response(null, { status: 200, headers: { "x-ra-blob-staged": "2" } }),
    );
    expect(await client.stagedBlobParts("bookfile:b1", 3, UPLOAD)).toBe(2);
    expect(requests).toEqual([`HEAD https://relay.test/v1/blobs/bookfile%3Ab1?upload=${UPLOAD}&parts=3`]);
    // Never more than the parts the upload has.
    expect(
      await recording(
        () => new Response(null, { status: 200, headers: { "x-ra-blob-staged": "9" } }),
      ).client.stagedBlobParts("bookfile:b1", 3, UPLOAD),
    ).toBe(3);
  });

  test("an older relay's plain HEAD answer means it cannot tell", async () => {
    // The key is absent: an older relay ignores the query and answers 404.
    expect(
      await recording(() => new Response(null, { status: 404 })).client.stagedBlobParts("bookfile:b1", 3, UPLOAD),
    ).toBeNull();
    // A committed key: 200 with the size headers but no staged count.
    const plainHead = () =>
      new Response(null, { status: 200, headers: { "x-ra-blob-bytes": "123", "x-ra-blob-parts": "3" } });
    expect(await recording(plainHead).client.stagedBlobParts("bookfile:b1", 3, UPLOAD)).toBeNull();
  });

  test("a read names the version it got, and part reads pin to it", async () => {
    const binary = (headers: Record<string, string>) => () =>
      new Response(new Uint8Array([2, 0, 0, 0, 2]), {
        status: 200,
        headers: { "content-type": "application/octet-stream", ...headers },
      });
    const { client, requests } = recording(binary({ "x-ra-blob-upload": UPLOAD }));
    expect(await client.getBlobVersioned("bookfile:b1")).toEqual({
      bytes: new Uint8Array([2, 0, 0, 0, 2]),
      version: UPLOAD,
    });
    await client.getBlobPart("bookfile:b1", 1, UPLOAD);
    await client.getBlobPart("bookfile:b1", 1, "untagged");
    await client.getBlobPart("bookfile:b1", 1);
    expect(requests.slice(1)).toEqual([
      `GET https://relay.test/v1/blobs/bookfile%3Ab1?part=1&upload=${UPLOAD}`,
      "GET https://relay.test/v1/blobs/bookfile%3Ab1?part=1&upload=untagged",
      "GET https://relay.test/v1/blobs/bookfile%3Ab1?part=1",
    ]);
    // A relay that names no versions: reads stay unpinned.
    expect((await recording(binary({})).client.getBlobVersioned("bookfile:b1"))?.version).toBeNull();
    expect(
      await recording(() => new Response(null, { status: 404 })).client.getBlobVersioned("bookfile:b1"),
    ).toBeNull();
  });

  test("a refused status query is the relay's answer, not a fresh start", async () => {
    const { client } = recording(() => new Response(null, { status: 401 }));
    const error = await outcome(client.stagedBlobParts("bookfile:b1", 3, UPLOAD));
    expect(error).toBeInstanceOf(RelayError);
    expect((error as RelayError).status).toBe(401);
  });
});

describe("the device list", () => {
  function recording(status: number, body: unknown) {
    const calls: { method: string; url: string; body: unknown }[] = [];
    const client = createRelayClient({
      baseUrl: "https://relay.test",
      session: () => "session",
      fetchFn: (async (url: string, init: RequestInit) => {
        calls.push({
          method: init.method ?? "GET",
          url,
          body: typeof init.body === "string" ? JSON.parse(init.body) : undefined,
        });
        return new Response(status === 204 ? null : JSON.stringify(body), {
          status,
          headers: { "content-type": "application/json" },
        });
      }) as unknown as typeof fetch,
    });
    return { client, calls };
  }

  test("sign-in names the device the session belongs to", async () => {
    const { client, calls } = recording(200, { session: "s", accountId: "a", email: "r@example.com", keys: null });
    await client.verifyMagicLink("token", { name: "Ada's Mac", platform: "macos" });
    expect(calls).toEqual([
      {
        method: "POST",
        url: "https://relay.test/v1/auth/verify",
        body: { token: "token", device: { name: "Ada's Mac", platform: "macos" } },
      },
    ]);
  });

  test("lists, labels and signs out devices on their routes", async () => {
    const listed = recording(200, { devices: [] });
    expect(await listed.client.listDevices()).toEqual([]);
    expect(listed.calls[0]).toMatchObject({ method: "GET", url: "https://relay.test/v1/devices" });

    const label = { name: "iPhone", platform: "ios" } as const;
    const labelled = recording(200, { device: { id: "x", ...label, current: true } });
    expect(await labelled.client.labelCurrentDevice(label)).toMatchObject(label);
    expect(labelled.calls[0]).toEqual({ method: "PUT", url: "https://relay.test/v1/devices/current", body: label });

    const signedOut = recording(204, null);
    await signedOut.client.signOutDevice("ab/cd");
    expect(signedOut.calls[0]).toMatchObject({ method: "DELETE", url: "https://relay.test/v1/devices/ab%2Fcd" });
  });
});
