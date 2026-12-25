import { testLlmConnection } from "@read-aware/agent";
import { appHttpFetch } from "@/platform/http-client";
import { accountFromConfig } from "@/features/ai/agent/account";
import type { AIConfig } from "@/features/ai/lib/ai-config";
import { requestAIConsent } from "@/features/ai";

/** Native configuration only. The public flow never accepts credentials or destinations. */
export const nativeConnectionTest = {
  async run(config: AIConfig): Promise<string> {
    await requestAIConsent(config);
    const { account, models } = accountFromConfig(config);
    return testLlmConnection(account, models.smart, { fetch: appHttpFetch });
  },
};
