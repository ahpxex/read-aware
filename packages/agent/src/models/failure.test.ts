import { describe, expect, test } from "bun:test";
import {
  ERR_AI_ACCESS,
  ERR_AI_AUTH,
  ERR_AI_NETWORK,
  ERR_AI_PROVIDER,
  ERR_AI_QUOTA,
  ERR_AI_RATE_LIMITED,
} from "@read-aware/core";
import { classifyModelFailure } from "./failure";

describe("classifyModelFailure", () => {
  test.each([
    // Vercel AI Gateway, recorded 2026-12-09: a bad key is a 401.
    [
      '401 {"error":{"message":"Authentication failed. Check that your Vercel credential is valid and has access to AI Gateway.","type":"authentication_error"}}',
      ERR_AI_AUTH,
    ],
    ['401 {"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}', ERR_AI_AUTH],
    // Key wording wins whatever the status.
    ['400 {"error":{"code":400,"message":"API key not valid. Please pass a valid API key."}}', ERR_AI_AUTH],
    ["403 Invalid API key provided", ERR_AI_AUTH],
  ])("a refused credential is an auth failure: %s", (message, code) => {
    expect(classifyModelFailure(message)).toMatchObject({ code, retryable: false });
  });

  test.each([
    // Vercel AI Gateway, recorded 2026-12-09: a valid key on the free tier asking for a paid model.
    '403 {"error":{"message":"Free tier users do not have access to this model. Buy AI Gateway Credit at https://vercel.com/d?to=x to use it (pricing: https://vercel.com/ai-gateway/models/meta/muse-ember-1.1), or switch to a model available on the free tier: https://vercel.com/ai-gateway/models?freeTier=true"}}',
    '403 {"type":"error","error":{"type":"permission_error","message":"Your API key does not have permission to use the specified resource."}}',
    '403 {"error":{"code":"unsupported_country_region_territory","message":"Country, region, or territory not supported"}}',
    "403 Forbidden",
  ])("a valid key without access to the model is an access failure, not a bad key: %s", (message) => {
    expect(classifyModelFailure(message)).toMatchObject({ code: ERR_AI_ACCESS, retryable: false });
  });

  test.each([
    [
      '402 {"error":{"message":"Insufficient funds. Add credits to continue."},"payment required"}',
      ERR_AI_QUOTA,
      false,
    ],
    ["429 You exceeded your current quota, please check your plan and billing details.", ERR_AI_QUOTA, false],
    ["429 Too Many Requests", ERR_AI_RATE_LIMITED, true],
    ["503 Service Unavailable", ERR_AI_PROVIDER, true],
    ["Load failed", ERR_AI_NETWORK, true],
  ])("other account and transport failures keep their categories: %s", (message, code, retryable) => {
    expect(classifyModelFailure(message)).toMatchObject({ code, retryable });
  });
});
