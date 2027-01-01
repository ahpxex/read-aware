/**
 * Where the faces of the curated reading fonts are kept on this device, and the
 * address a stylesheet loads each from.
 *
 * In the app the shell keeps them as files and serves them over `rablob://`
 * (`reading_fonts.rs`). A `blob:` URL will not do there: its bytes live in
 * WebKit's network process, which iOS ends while the app is in the background,
 * and a face asked for after that fails for the rest of the session. In a
 * browser, which has no shell, they stay in IndexedDB behind `blob:` URLs.
 *
 * Versions up to 0.8.0 kept them in IndexedDB in the app too. Those faces move
 * to the shell as they are used, so nobody downloads a font twice or loses one
 * while offline.
 */
import type { CuratedFontFace } from "./curated-fonts-data.generated";
import { customSchemeUrl } from "@/platform/custom-scheme";
import { isTauri } from "@/platform/environment";
import { invoke } from "@/platform/ipc";
import { createLogger } from "@/platform/logger";
import { rememberedRead } from "@/platform/remembered-read";

const log = createLogger("curated-fonts");

// ── The browser's store, and the app's before 0.8.1 ─────────────────────────

const DB_NAME = "read-aware-fonts";
const STORE = "faces";

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/** Opened once per session; a failed open is tried again next time. */
const db = rememberedRead(openDb);

function idbRead<T>(database: IDBDatabase, ask: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const req = ask(database.transaction(STORE, "readonly").objectStore(STORE));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function idbWrite(database: IDBDatabase, change: (store: IDBObjectStore) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = database.transaction(STORE, "readwrite");
    change(tx.objectStore(STORE));
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

const idbAddresses = async () => new Set(await idbRead(await db(), (store) => store.getAllKeys()));

/** A face's bytes from IndexedDB. It only saves a download: unreadable counts as missing. */
async function idbFace(url: string): Promise<ArrayBuffer | undefined> {
  try {
    return await idbRead<ArrayBuffer | undefined>(await db(), (store) => store.get(url));
  } catch (error) {
    log.warn("Could not read a cached font face", error);
    return undefined;
  }
}

// ── The shell's store ───────────────────────────────────────────────────────

/** The name the shell keeps a face under: the hash of its address. */
async function shellKey(url: string): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(url)));
  return [...hash].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** The faces the shell keeps, listed once per session and added to as more arrive. */
const shellFaces = rememberedRead(async () => new Set(await invoke<string[]>("reading_fonts_stored")));

// ── Both ────────────────────────────────────────────────────────────────────

/** 每个分片的下载时限 —— CDN 被墙时 fetch 会挂到操作系统级超时,必须自己兜底。 */
const FACE_FETCH_TIMEOUT_MS = 20_000;

async function download(url: string): Promise<ArrayBuffer> {
  const res = await fetch(url, { signal: AbortSignal.timeout(FACE_FETCH_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`Font fetch failed (${res.status}) for ${url}`);
  return res.arrayBuffer();
}

const blobUrl = (bytes: ArrayBuffer) => URL.createObjectURL(new Blob([bytes], { type: "font/woff2" }));

async function browserAddress(url: string): Promise<string> {
  const cached = await idbFace(url);
  if (cached) return blobUrl(cached);
  const bytes = await download(url);
  await db()
    .then((database) => idbWrite(database, (store) => store.put(bytes, url)))
    .catch((error: unknown) => log.warn("Could not cache a font face", error));
  return blobUrl(bytes);
}

async function shellAddress(url: string): Promise<string> {
  const key = await shellKey(url);
  const address = customSchemeUrl("rablob", `reading-font/${key}`);
  const kept = await shellFaces().catch((error: unknown) => {
    log.warn("Could not list the stored font faces", error);
    return new Set<string>();
  });
  if (kept.has(key)) return address;
  const earlier = await idbFace(url);
  const bytes = earlier ?? (await download(url));
  try {
    await invoke("reading_font_keep", bytes, { headers: { "x-font-key": key } });
  } catch (error) {
    // No room, say. The font still shows, for as long as a blob URL lasts.
    log.warn("Could not store a font face", error);
    return blobUrl(bytes);
  }
  kept.add(key);
  if (earlier)
    await db()
      .then((database) => idbWrite(database, (store) => store.delete(url)))
      .catch((error: unknown) => log.warn("Could not drop a moved font face", error));
  return address;
}

/** An address the face loads from, downloading it unless this device has it. */
export function faceAddress({ url }: CuratedFontFace): Promise<string> {
  return isTauri() ? shellAddress(url) : browserAddress(url);
}

/** Whether every one of `faces` can be had without the network. Rejects when that cannot be told. */
export async function facesOnDevice(faces: CuratedFontFace[]): Promise<boolean> {
  let missing = faces.map((face) => face.url);
  if (isTauri()) {
    const kept = await shellFaces();
    const stored = await Promise.all(missing.map(async (url) => kept.has(await shellKey(url))));
    missing = missing.filter((_, index) => !stored[index]);
  }
  if (!missing.length) return true;
  const cached = await idbAddresses();
  return missing.every((url) => cached.has(url));
}
