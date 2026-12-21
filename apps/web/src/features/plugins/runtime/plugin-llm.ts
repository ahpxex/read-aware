import type { InferenceHistoryStorage } from "./plugin-inference-history";
import type { AgentRuntime, ModelRole, OneShotInput } from "@read-aware/agent";
import {
  validateModelImages,
  MODEL_IMAGES_MAX_COUNT,
  MODEL_IMAGE_MAX_BYTES,
  MODEL_IMAGES_MAX_BYTES,
  type ModelImageInput,
  AppError,
  ERR_AI_BUSY,
  ERR_AI_REQUEST_CANCELLED,
  ERR_AI_REQUEST_TIMEOUT,
  ERR_PLUGIN_INVALID_ARGUMENT,
} from "@read-aware/core";
import type { PluginHostServices } from "@read-aware/plugin-types";
import { AiNotConfiguredError } from "@/features/ai/lib/ai-errors";
import { createLogger } from "@/platform/logger";
import type { PluginLifecycleController } from "./plugin-lifecycle";
import { PluginInferenceReceipts } from "./plugin-inference-receipts";
import { assertOperationAvailable, type OperationAvailabilityPort } from "@read-aware/core";

const LIMITS = {
  defaultTimeoutMs: 60_000,
  maxTimeoutMs: 110_000,
  perPluginLimit: 2,
  appLimit: 8,
  maxOutputTokensLimit: 65_536,
  maxImageCount: MODEL_IMAGES_MAX_COUNT,
  maxImageBytes: MODEL_IMAGE_MAX_BYTES,
  maxImageTotalBytes: MODEL_IMAGES_MAX_BYTES,
  maxTotalOutputTokensLimit: 131_072,
  maxOutputCharsLimit: 262_144,
  maxInputChars: 262_144,
};
const log = createLogger("plugin-llm");
type Input = Omit<OneShotInput, "trackSource" | "onAttempt" | "images" | "model" | "modelId"> & {
  images?: { resourceId: string }[];
  model?: ModelRole | { choice: string };
  timeoutMs?: number;
  requestId?: string;
};

/**
 * A plugin's declared model choice (llm 1.8), resolved when its request runs:
 * the role it falls back to and the user's pick for the current provider, if
 * any. Undefined for a choice the manifest does not declare.
 */
export type PluginModelChoiceResolver = (choice: string) => { role: ModelRole; modelId?: string } | undefined;

export class PluginInferenceSlots {
  private total = 0;
  private readonly owners = new Map<string, number>();
  acquire(pluginId: string): () => void {
    const owned = this.owners.get(pluginId) ?? 0;
    if (owned >= LIMITS.perPluginLimit || this.total >= LIMITS.appLimit) {
      throw new AppError(ERR_AI_BUSY, "Plugin inference capacity is occupied", { retryable: true });
    }
    this.total++;
    this.owners.set(pluginId, owned + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.total--;
      const remaining = this.owners.get(pluginId)! - 1;
      if (remaining) this.owners.set(pluginId, remaining);
      else this.owners.delete(pluginId);
    };
  }
}
const slots = new PluginInferenceSlots();

function normalize(input: Input): Input {
  const invalid = (): never => {
    throw new AppError(ERR_PLUGIN_INVALID_ARGUMENT, "Invalid plugin inference request");
  };
  if (!input || typeof input !== "object" || typeof input.prompt !== "string") return invalid();
  if (input.system !== undefined && typeof input.system !== "string") return invalid();
  if (
    input.model !== undefined &&
    input.model !== "fast" &&
    input.model !== "smart" &&
    !(
      typeof input.model === "object" &&
      input.model !== null &&
      typeof input.model.choice === "string" &&
      Object.keys(input.model).length === 1
    )
  )
    return invalid();
  if (input.thinking !== undefined && input.thinking !== "off") return invalid();
  if (input.schema !== undefined && (!input.schema || typeof input.schema !== "object" || Array.isArray(input.schema)))
    return invalid();
  if (input.onText !== undefined && typeof input.onText !== "function") return invalid();
  if (input.schema && input.onText) return invalid();
  if (input.signal !== undefined && !(input.signal instanceof AbortSignal)) return invalid();
  if (
    input.requestId !== undefined &&
    (typeof input.requestId !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(input.requestId))
  )
    return invalid();
  if (
    input.maxOutputTokens !== undefined &&
    (!Number.isSafeInteger(input.maxOutputTokens) ||
      input.maxOutputTokens < 1 ||
      input.maxOutputTokens > LIMITS.maxOutputTokensLimit)
  )
    return invalid();
  if (
    input.images !== undefined &&
    (!Array.isArray(input.images) ||
      input.images.length > MODEL_IMAGES_MAX_COUNT ||
      Array.from(input.images).some(
        (image) =>
          !image ||
          typeof image !== "object" ||
          typeof image.resourceId !== "string" ||
          !image.resourceId.length ||
          image.resourceId.length > 256 ||
          Object.keys(image).some((key) => key !== "resourceId"),
      ))
  )
    return invalid();
  if (
    input.maxTotalOutputTokens !== undefined &&
    (!Number.isSafeInteger(input.maxTotalOutputTokens) ||
      input.maxTotalOutputTokens < 1 ||
      input.maxTotalOutputTokens > LIMITS.maxTotalOutputTokensLimit)
  )
    return invalid();
  if (
    input.maxOutputChars !== undefined &&
    (!Number.isSafeInteger(input.maxOutputChars) ||
      input.maxOutputChars < 1 ||
      input.maxOutputChars > LIMITS.maxOutputCharsLimit)
  )
    return invalid();
  if (input.prompt.length + (input.system?.length ?? 0) > LIMITS.maxInputChars)
    throw new AppError("ai/input-budget-exceeded", "Inference text input exceeds its budget");
  const timeoutMs = input.timeoutMs ?? LIMITS.defaultTimeoutMs;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > LIMITS.maxTimeoutMs) return invalid();
  return {
    images: input.images?.map((image) => ({ resourceId: image.resourceId })),
    prompt: input.prompt,
    system: input.system,
    model: typeof input.model === "object" ? { choice: input.model.choice } : (input.model ?? "fast"),
    thinking: input.thinking,
    timeoutMs,
    signal: input.signal,
    maxOutputTokens: input.maxOutputTokens,
    maxTotalOutputTokens: input.maxTotalOutputTokens,
    maxOutputChars: input.maxOutputChars,
    requestId: input.requestId,
    schema: input.schema === undefined ? undefined : structuredClone(input.schema),
    readingContext: input.readingContext === undefined ? undefined : structuredClone(input.readingContext),
    onText: input.onText,
  };
}

export function createPluginLlm(
  pluginId: string,
  lifecycle: PluginLifecycleController,
  /** Null when AI is not set up; rejects when a saved credential cannot be read. */
  getRuntime: () =>
    | Pick<AgentRuntime, "ask" | "askDetailed">
    | null
    | Promise<Pick<AgentRuntime, "ask" | "askDetailed"> | null>,
  capacity = slots,
  readImage?: (id: string, signal: AbortSignal) => Promise<ModelImageInput>,
  historyStorage?: InferenceHistoryStorage,
  availability?: OperationAvailabilityPort,
  modelChoice: PluginModelChoiceResolver = () => undefined,
): NonNullable<PluginHostServices["llm"]> {
  const receipts = new PluginInferenceReceipts(lifecycle, historyStorage);
  const run = async (raw: Input, detailed: boolean): Promise<unknown> => {
    lifecycle.assertActive(detailed ? "services.llm.askDetailed" : "services.llm.ask");
    const input = normalize(raw);
    const choice = typeof input.model === "object" ? input.model.choice : undefined;
    const chosen = choice === undefined ? undefined : modelChoice(choice);
    if (choice !== undefined && !chosen)
      throw new AppError(ERR_PLUGIN_INVALID_ARGUMENT, "Plugin inference names an undeclared model choice");
    // Resolved once, before admission: the request keeps the model it started with.
    const role: ModelRole = chosen?.role ?? (input.model as ModelRole);
    const modelId = chosen?.modelId;
    const deadlineAt = Date.now() + input.timeoutMs!;
    const controller = new AbortController();
    const cancel = () => controller.abort(new AppError(ERR_AI_REQUEST_CANCELLED, "Plugin inference was cancelled"));
    const receipt = input.requestId === undefined ? undefined : await receipts.begin(input.requestId, cancel);
    let cleanup: Promise<void> | undefined;
    try {
      if (input.signal?.aborted || lifecycle.signal.aborted)
        throw new AppError(ERR_AI_REQUEST_CANCELLED, "Plugin inference was cancelled before dispatch");
      if (Date.now() >= deadlineAt)
        throw new AppError(ERR_AI_REQUEST_TIMEOUT, "Plugin inference deadline exceeded during admission");
      const release = capacity.acquire(pluginId);
      const external = AbortSignal.any([lifecycle.signal, ...(input.signal ? [input.signal] : [])]);
      external.addEventListener("abort", cancel, { once: true });
      if (external.aborted) cancel();
      const timer = setTimeout(
        () => controller.abort(new AppError(ERR_AI_REQUEST_TIMEOUT, "Plugin inference deadline exceeded")),
        Math.max(0, deadlineAt - Date.now()),
      );
      const sources = new Set<Promise<unknown>>();
      const trackSource = (source: Promise<unknown>) => {
        sources.add(source);
        void source.then(
          () => sources.delete(source),
          (error) => {
            sources.delete(source);
            if (
              controller.signal.aborted &&
              error !== controller.signal.reason &&
              !(error instanceof Error && error.name === "AbortError")
            ) {
              log.warn("Provider source failed after plugin inference cancellation", error);
            }
          },
        );
      };
      const work = Promise.resolve()
        .then(async () => {
          controller.signal.throwIfAborted();
          const images: ModelImageInput[] = [];
          for (const image of input.images ?? []) {
            if (!readImage) throw new AppError("ai/invalid-image", "Image input is unavailable");
            images.push(await readImage(image.resourceId, controller.signal));
            validateModelImages(images);
            controller.signal.throwIfAborted();
          }
          if (availability)
            assertOperationAvailable(
              // Checked for the role: the runtime itself rejects images a picked model cannot read.
              await availability.check(
                { operation: "llm.infer", model: role, images: images.length > 0 },
                controller.signal,
              ),
            );
          controller.signal.throwIfAborted();
          // Resolve the current runtime after resource/precondition reads. A
          // cached query result cannot authorize a now-unconfigured request.
          const runtime = await getRuntime();
          if (!runtime) throw new AiNotConfiguredError();
          controller.signal.throwIfAborted();
          const base = {
            images,
            prompt: input.prompt,
            system: input.system,
            model: role,
            ...(modelId === undefined ? {} : { modelId }),
            thinking: input.thinking,
            readingContext: input.readingContext,
            signal: controller.signal,
            trackSource,
            maxOutputTokens:
              input.maxOutputTokens ??
              (input.maxTotalOutputTokens === undefined ? undefined : LIMITS.maxOutputTokensLimit),
            maxTotalOutputTokens: input.maxTotalOutputTokens,
            maxOutputChars: input.maxOutputChars,
            onAttempt: receipt?.attempt,
          };
          if (detailed)
            return input.schema
              ? runtime.askDetailed({ ...base, schema: input.schema })
              : runtime.askDetailed({ ...base, onText: input.onText });
          return input.schema
            ? runtime.ask({ ...base, schema: input.schema })
            : runtime.ask({ ...base, onText: input.onText });
        })
        .catch((error) => {
          controller.abort(error);
          throw error;
        });
      // Caller cancellation is prompt. Capacity and retirement still wait for the
      // original provider source, even if the policy wrapper has already rejected.
      cleanup = (async () => {
        await Promise.allSettled([work]);
        while (sources.size) await Promise.allSettled([...sources]);
      })().finally(() => {
        clearTimeout(timer);
        external.removeEventListener("abort", cancel);
        release();
      });
      lifecycle.trackCleanup(cleanup);
      let onAbort!: () => void;
      const aborted = new Promise<never>((_, reject) => {
        onAbort = () => reject(controller.signal.reason);
        controller.signal.addEventListener("abort", onAbort, { once: true });
        if (controller.signal.aborted) onAbort();
      });
      try {
        const value = await Promise.race([work, aborted]);
        controller.signal.throwIfAborted();
        await receipt?.finish();
        return value;
      } finally {
        controller.signal.removeEventListener("abort", onAbort);
      }
    } catch (error) {
      const failure = error ?? new AppError("ai/unknown", "Inference failed without an error");
      try {
        await receipt?.finish(failure);
      } catch (writeError) {
        log.warn("Could not persist inference failure metadata", writeError);
      }
      throw failure;
    } finally {
      if (receipt) {
        if (cleanup) lifecycle.trackCleanup(cleanup.then(() => receipt.settle()));
        else lifecycle.trackCleanup(receipt.settle());
      }
    }
  };
  return {
    ask: (input: Input) => run(input, false),
    askDetailed: (input: Input) => run(input, true),
    getRequest: async (id: string) => receipts.get(id),
    listRequests: async () => receipts.list(),
    cancelRequest: async (id: string) => receipts.cancel(id),
    policy: async () => {
      lifecycle.assertActive("services.llm.policy");
      return { ...LIMITS };
    },
  } as NonNullable<PluginHostServices["llm"]>;
}
