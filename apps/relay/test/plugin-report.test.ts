/** Reports about marketplace plugins: kept, mailed to the operator, bounded. */
import { describe, expect, test } from "bun:test";
import { makeRelay, post } from "./harness";

const report = {
  pluginId: "shelf-taxonomy",
  pluginVersion: "0.2.1",
  reason: "privacy",
  details: "It sends my notes\nsomewhere.",
  contact: null,
  appVersion: "0.8.0",
  platform: "ios",
};

function relayWithMail(send: (subject: string, text: string) => Promise<void>) {
  return makeRelay({}, {}, {}, null, null, { operatorMail: { send } });
}

describe("plugin reports", () => {
  test("a report is stored and reaches the operator", async () => {
    const mails: string[][] = [];
    const r = relayWithMail(async (...mail) => void mails.push(mail));
    const res = await r.handle(post("/v1/plugin-reports", report));
    expect(res.status).toBe(200);
    const { reportId } = (await res.json()) as { reportId: string };
    expect(JSON.parse(new TextDecoder().decode(r.reportPayloads.get(reportId)))).toEqual({ kind: "plugin", ...report });
    expect(mails).toHaveLength(1);
    expect(mails[0]![0]).toContain("shelf-taxonomy (privacy)");
    expect(mails[0]![1]).toContain("It sends my notes\nsomewhere.");
  });

  test("a mail that fails does not lose the report", async () => {
    const r = relayWithMail(async () => {
      throw new Error("mail is down");
    });
    expect((await r.handle(post("/v1/plugin-reports", report))).status).toBe(200);
    expect(r.reportPayloads.size).toBe(1);
  });

  test("malformed or endless reports are refused", async () => {
    const r = makeRelay({ maxReportsPerIpPerDay: 1 });
    for (const bad of [
      { pluginId: "../x" },
      { reason: "boring" },
      { details: "x".repeat(4_001) },
      { contact: "a\r\nBcc: b@example.com" },
      { pluginVersion: "" },
    ]) {
      expect((await r.handle(post("/v1/plugin-reports", { ...report, ...bad }))).status).toBe(400);
    }
    expect((await r.handle(post("/v1/plugin-reports", report))).status).toBe(200);
    expect((await r.handle(post("/v1/plugin-reports", report))).status).toBe(429);
  });
});
