import { InferenceBudget, type InferenceBudgetOptions } from "./inference-budget";
import type { Api, AssistantMessage, Model } from "@earendil-works/pi-ai";
import { AppError, validateModelImages } from "@read-aware/core";
import type { InferenceAttemptReceipt, InferenceResult, ModelReadingContext } from "@read-aware/core";
import type { CompleteFn, StreamFn, InferenceSourceTracking } from "../models/complete";
import { classifyModelFailure } from "../models/failure";
import type { ModelRole } from "../models/roles";
import { extractJsonObject, schemaViolations } from "../structured";
import { modelReadingPrompt, validateModelReadingContext } from "./model-reading-context";
import { readingContextCall, type ReadingContextPolicy } from "./reading-context-policy";
import { inferenceReceipt } from "./inference-receipt";

export type OneShotInput = InferenceSourceTracking &
  InferenceBudgetOptions & {
    prompt: string;
    /** Host-decoded bounded image inputs; never raw plugin URLs. */
    images?: import("@read-aware/core").ModelImageInput[];
    system?: string;
    model?: ModelRole;
    /**
     * Host only: send with this model of the active account instead of the
     * role's. The role still sets the thinking effort and output defaults; a
     * plugin names a declared choice and never sees or supplies an id.
     */
    modelId?: string;
    /**
     * `"off"` sends this request without thinking, whatever the role's
     * configured effort: for short answers a reader waits on, where reasoning
     * first only delays the reply. Models that cannot disable it still think.
     */
    thinking?: "off";
    readingContext?: ModelReadingContext;
    schema?: Record<string, unknown>;
    /** A returned promise paces the stream: the next delta waits for it. */
    onText?: (delta: string) => unknown;
    signal?: AbortSignal;
    /** Requested output cap for each attempt, not a total cost/token budget. */
    maxOutputTokens?: number;
    /** Host-only terminal attempt metadata, including late provider settlement after cancellation.
     * Never carries generated text. The callback must not throw. */
    onAttempt?: (receipt: InferenceAttemptReceipt) => void;
  };

type OneShotDeps = {
  resolveModel: (role: ModelRole) => Model<Api>;
  lookupModel: (id: string) => Model<Api>;
  completeFns: Record<ModelRole, CompleteFn>;
  streamFns: Record<ModelRole, StreamFn>;
  /** The same seams with thinking off, used when a request asks for it. */
  unthinking: { complete: CompleteFn; stream: StreamFn };
  readingContextPolicy?: ReadingContextPolicy;
};

export async function askOneShot(input: OneShotInput, deps: OneShotDeps): Promise<unknown> {
  return (await askOneShotDetailed(input, deps)).value;
}

export async function askOneShotDetailed(input: OneShotInput, deps: OneShotDeps): Promise<InferenceResult> {
  if (input.schema && input.onText) throw new Error("ask: schema and onText are mutually exclusive");
  if (
    input.maxOutputTokens !== undefined &&
    (!Number.isSafeInteger(input.maxOutputTokens) || input.maxOutputTokens < 1)
  ) {
    throw new Error("ask: maxOutputTokens must be a positive safe integer");
  }
  if (input.thinking !== undefined && input.thinking !== "off") throw new Error('ask: thinking may only be "off"');
  const budget = new InferenceBudget(input);
  const images = input.images === undefined ? [] : validateModelImages(input.images);
  const attempts: InferenceAttemptReceipt[] = [];
  const reading = input.readingContext === undefined ? undefined : validateModelReadingContext(input.readingContext);
  const failed = new AbortController();
  const signal = input.signal ? AbortSignal.any([input.signal, failed.signal]) : failed.signal;
  const call = readingContextCall(reading ? deps.readingContextPolicy : undefined, signal);
  try {
    call?.assertAllowed();
    const originalPrompt = reading ? modelReadingPrompt(input.prompt, reading, call!.permissions) : input.prompt;
    const complete = async (system: string | undefined, prompt: string): Promise<string> => {
      call?.assertAllowed();
      const role = input.model ?? "fast";
      const model = input.modelId === undefined ? deps.resolveModel(role) : deps.lookupModel(input.modelId);
      const completeFn = input.thinking === "off" ? deps.unthinking.complete : deps.completeFns[role];
      const streamFn = input.thinking === "off" ? deps.unthinking.stream : deps.streamFns[role];
      if (images.length && !model.input?.includes("image"))
        throw new AppError("ai/image-unsupported", "Selected model does not support images");
      budget.input(system, prompt);
      const reservation = budget.reserve(input.maxOutputTokens, model.maxTokens);
      const maxTokens = reservation.maxTokens;
      const context = {
        systemPrompt: system,
        messages: [
          {
            role: "user" as const,
            content: images.length
              ? [
                  { type: "text" as const, text: prompt },
                  ...images.map((image) => ({ type: "image" as const, ...image })),
                ]
              : prompt,
            timestamp: Date.now(),
          },
        ],
      };
      let recorded = false;
      const record = (message?: AssistantMessage) => {
        if (recorded) return;
        recorded = true;
        const receipt = inferenceReceipt(model, message, maxTokens);
        reservation.record(receipt);
        attempts.push(receipt);
        input.onAttempt?.(structuredClone(receipt));
      };
      const trackSource = (source: Promise<unknown>) => {
        // Observe the SDK's terminal result, not a policy wrapper's early abort.
        const receiptSource = source.then(
          (message) => {
            if (message && typeof message === "object" && "stopReason" in message) record(message as AssistantMessage);
          },
          () => record(),
        );
        input.trackSource?.(source);
        input.trackSource?.(receiptSource);
      };
      const run = async () => {
        let message;
        if (input.onText) {
          const stream = streamFn(model, context, { signal: call.signal, trackSource, maxTokens });
          for await (const event of stream) {
            call?.assertAllowed();
            if (event.type === "text_delta") {
              budget.output(event.delta);
              await call.wait(Promise.resolve(input.onText!(event.delta)));
            }
          }
          message = await stream.result();
        } else {
          message = await completeFn(model, context, { signal: call.signal, trackSource, maxTokens });
        }
        record(message);
        call?.assertAllowed();
        if (message.stopReason === "error") throw classifyModelFailure(message.errorMessage ?? "ask failed");
        if (message.stopReason === "aborted") throw new Error(message.errorMessage ?? "ask aborted");
        reservation.assertWithinBudget();
        const text = message.content
          .filter((block): block is { type: "text"; text: string } => block.type === "text")
          .map((block) => block.text)
          .join("");
        if (!input.onText) budget.output(text);
        return text;
      };
      return call ? call.wait(run()) : run();
    };
    if (!input.schema) return { value: await complete(input.system, originalPrompt), attempts };

    const instruction =
      "Return ONLY a single JSON object — no prose, no markdown, no code fences. " +
      `It must validate against this JSON Schema:\n${JSON.stringify(input.schema)}`;
    const system = input.system ? `${input.system}\n\n${instruction}` : instruction;
    let feedback = "";
    for (let attempt = 0; attempt < 2; attempt++) {
      const prompt =
        attempt === 0
          ? originalPrompt
          : `${originalPrompt}\n\nYour previous reply was invalid (${feedback}). Reply again with ONLY the corrected JSON object.`;
      const text = await complete(system, prompt);
      try {
        const value: unknown = JSON.parse(extractJsonObject(text));
        const problems = schemaViolations(value, input.schema);
        if (problems.length === 0) return { value, attempts };
        feedback = problems.slice(0, 5).join("; ");
      } catch (error) {
        feedback = error instanceof Error ? error.message : String(error);
      }
    }
    throw new Error(`structured ask failed schema validation: ${feedback}`);
  } catch (error) {
    failed.abort(error);
    throw error;
  } finally {
    call.dispose();
  }
}
