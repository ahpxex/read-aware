import { afterAll, beforeAll, expect, test } from "bun:test";
import { initI18n, LOCALES } from "@/i18n";
import { i18n } from "@/i18n/instance";
import type { SyncCycleProgress } from "@/platform/sync/sync-engine";
import { backfillRemainingText, lastCycleText, pendingText, syncPhaseText, waitingText } from "./sync-progress-text";

beforeAll(async () => {
  await initI18n("en");
  // Every language's settings strings, so a fixed-language `t` finds them.
  await i18n.loadLanguages([...LOCALES]);
});

afterAll(async () => {
  await i18n.changeLanguage("en");
});

const settings = (locale: string) => i18n.getFixedT(locale, "settings");

const progress = (patch: Partial<SyncCycleProgress>): SyncCycleProgress => ({
  phase: "pull",
  verified: 0,
  backfilled: 0,
  backfillFrontier: 0,
  backfillCursor: 0,
  pulled: 0,
  received: 0,
  pushed: 0,
  blobsDone: 0,
  blobsTotal: 0,
  blobsUploaded: 0,
  blobsFailed: 0,
  blobKey: null,
  blobDirection: null,
  blobPartsDone: 0,
  blobPartsTotal: 0,
  ...patch,
});

test("a count of one reads in the singular and any other count in the plural", () => {
  const t = settings("en");
  expect(pendingText(t, { events: 1, blobs: 1 })).toBe("Waiting to send: 1 change, 1 file");
  expect(pendingText(t, { events: 3, blobs: 5 })).toBe("Waiting to send: 3 changes, 5 files");
  expect(pendingText(t, { events: 1, blobs: 0 })).toBe("Waiting to send: 1 change, 0 files");
  expect(lastCycleText(t, { pulled: 1, pushed: 1, blobs: 1 })).toBe("Last sync: 1 received · 1 sent · 1 file");
  expect(lastCycleText(t, { pulled: 12, pushed: 4, blobs: 2 })).toBe("Last sync: 12 received · 4 sent · 2 files");
  expect(backfillRemainingText(t, 1)).toBe("Older history is still coming in: 1 change to go");
  expect(backfillRemainingText(t, 40)).toBe("Older history is still coming in: 40 changes to go");
});

test("Russian picks one, few or many by the number's ending", () => {
  const t = settings("ru");
  expect(pendingText(t, { events: 1, blobs: 1 })).toBe("Ожидают отправки: 1 изменение, 1 файл");
  expect(pendingText(t, { events: 3, blobs: 2 })).toBe("Ожидают отправки: 3 изменения, 2 файла");
  expect(pendingText(t, { events: 5, blobs: 11 })).toBe("Ожидают отправки: 5 изменений, 11 файлов");
  expect(pendingText(t, { events: 21, blobs: 22 })).toBe("Ожидают отправки: 21 изменение, 22 файла");
  expect(backfillRemainingText(t, 1)).toBe("История ещё догружается: осталось 1 изменение");
  expect(backfillRemainingText(t, 25)).toBe("История ещё догружается: осталось 25 изменений");
});

test("French and Spanish read a million in their many form, not a missing key", () => {
  expect(pendingText(settings("fr"), { events: 1, blobs: 2 })).toBe("En attente d’envoi : 1 modification, 2 fichiers");
  expect(pendingText(settings("fr"), { events: 1_000_000, blobs: 0 })).toBe(
    "En attente d’envoi : 1000000 de modifications, 0 fichier",
  );
  expect(pendingText(settings("es"), { events: 1, blobs: 2 })).toBe("Pendiente de envío: 1 cambio, 2 archivos");
  expect(pendingText(settings("es"), { events: 1_000_000, blobs: 1 })).toBe(
    "Pendiente de envío: 1000000 de cambios, 1 archivo",
  );
});

test("the live phase counts take the plural form of their number in every language", () => {
  for (const locale of LOCALES) {
    const t = settings(locale);
    for (const count of [0, 1, 2, 5, 21, 1_000_000]) {
      for (const text of [
        syncPhaseText(t, progress({ phase: "pull", pulled: count })),
        syncPhaseText(t, progress({ phase: "verify", verified: count })),
        syncPhaseText(t, progress({ phase: "push", pushed: count })),
        backfillRemainingText(t, count),
        pendingText(t, { events: count, blobs: count }),
        lastCycleText(t, { pulled: count, pushed: count, blobs: count }),
      ]) {
        expect(text, `${locale} ${count}`).toContain(String(count));
        expect(text, `${locale} ${count}`).not.toContain("dataSync.");
        expect(text, `${locale} ${count}`).not.toContain("{{");
      }
    }
  }
});

test("an interrupted sync says why it stands still and when it goes on, in every language", () => {
  const until = new Date(2026, 11, 30, 14, 32).getTime();
  const en = settings("en");
  expect(waitingText(en, { until, code: "sync/network" })).toStartWith("Can’t reach the sync server. Sync resumes");
  expect(waitingText(en, { until, code: "sync/rate-limited" })).toStartWith("The server isn’t accepting more");
  expect(waitingText(en, { until, code: "sync/server" })).toStartWith("The server isn’t accepting more");
  expect(waitingText(en, { until, code: null })).toStartWith("Some files didn’t get through.");
  for (const locale of LOCALES)
    for (const code of ["sync/network", "sync/server", null])
      expect(waitingText(settings(locale), { until, code }), locale).toContain("32");
});
