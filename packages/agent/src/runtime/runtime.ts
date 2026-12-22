/**
 * 运行时入口：按 scope 缓存线程实例，暴露与 ChatTransport 同形的 sendTurn。
 * 将来 apps/web 的适配器就是「new 一个 AgentRuntime + 映射 chunk 类型」这么薄。
 */
import type { ThreadChunk } from "../chunks";
import { digestBookCatchUp, digestBookTick } from "../memory/graph-upkeep";
import { AUTOMATIC_DIGEST_BACKLOG_CHARS } from "../memory/digest-run";
import type { DigestReport } from "../memory/digest-run";
import { runConsolidationPass, type ConsolidationReport } from "../memory/consolidation";
import { ConsolidationCheckpoint } from "../memory/consolidation-checkpoint";
import { runIdentityConsolidation } from "../memory/identity-consolidation";
import { runMemoryBuild } from "../memory/build-policy";
import {
  accountCredential,
  createModelLookup,
  type LlmAccount,
  type ModelLookup,
  type RoleModels,
} from "../models/accounts";
import { createCompleteFn, createStreamFn, type CompleteFn, type StreamFn } from "../models/complete";
import { buildProviderRegistry } from "../models/registry";
import type { ModelRole, ResolveModel, RoleThinking } from "../models/roles";
import type { AgentFetch } from "../models/transport";
import { AppError, type Id } from "@read-aware/core";
import type { RuntimeDeps } from "../ports";
import { askOneShot, askOneShotDetailed, type OneShotInput } from "./one-shot";
import { threadScopeKey, type ThreadScope } from "../thread-scope";
import { AgentThread, type SendTurnInput } from "./thread";
import { ThreadTitler, type ThreadTitleReport } from "./thread-titles";

export interface AgentRuntimeOptions {
  deps: RuntimeDeps;
  account: LlmAccount;
  models: RoleModels;
  /** 各档位的 thinking effort，缺省全 "off"（不发 thinking 参数）。 */
  thinking?: RoleThinking;
  /** HTTP transport supplied by the desktop host (Tauri native fetch in production). */
  fetch?: AgentFetch;
  maxWindowTurns?: number;
  /** Host clock for time-only maintenance eligibility; tests inject exact boundaries. */
  now?: () => number;
  /**
   * 宿主对解析出的模型做最后修饰的接缝——产品用它注入用户配置的
   * OpenRouter 上游路由（compat.openRouterRouting），eval 用同型接缝
   * 注入 Baidu/千帆偏好。缺省恒等。
   */
  transformModel?: <T extends { provider: string; compat?: object }>(model: T) => T;
}

export class AgentRuntime {
  private readonly options: AgentRuntimeOptions;
  private readonly deps: RuntimeDeps;
  private readonly resolveModel: ResolveModel;
  /** Any model id of the account, for one-shot requests the host routes to a chosen model. */
  private readonly lookupModel: ModelLookup;
  private readonly thinking: RoleThinking;
  private readonly completeFns: Record<ModelRole, CompleteFn>;
  private readonly streamFns: Record<ModelRole, StreamFn>;
  /** Thinking off regardless of role, for one-shot requests that ask for it. */
  private readonly unthinking: { complete: CompleteFn; stream: StreamFn };
  private readonly threads = new Map<string, AgentThread>();
  private readonly titler: ThreadTitler;
  /** Title calls started after turns, until they settle; `flushBackgroundWork` drains them. */
  private readonly titleWork = new Set<Promise<void>>();
  private readonly consolidationCheckpoint = new ConsolidationCheckpoint();
  private consolidationWork: Promise<ConsolidationReport | null> | null = null;

  constructor(options: AgentRuntimeOptions) {
    this.options = options;
    this.deps = options.deps;
    const registry = buildProviderRegistry();
    const lookup = createModelLookup(options.account, [options.models.smart, options.models.fast], registry);
    const transform = options.transformModel ?? (<T>(model: T) => model);
    this.lookupModel = (id) => transform(lookup(id));
    this.resolveModel = (role) => this.lookupModel(options.models[role]);
    this.thinking = options.thinking ?? { smart: "off", fast: "off" };
    this.completeFns = {
      smart: createCompleteFn(registry, options.account, this.thinking.smart, options.fetch),
      fast: createCompleteFn(registry, options.account, this.thinking.fast, options.fetch),
    };
    this.streamFns = {
      smart: createStreamFn(registry, options.account, this.thinking.smart, options.fetch),
      fast: createStreamFn(registry, options.account, this.thinking.fast, options.fetch),
    };
    this.unthinking = {
      complete: createCompleteFn(registry, options.account, "off", options.fetch),
      stream: createStreamFn(registry, options.account, "off", options.fetch),
    };
    this.titler = new ThreadTitler({
      conversations: this.deps.conversations,
      complete: this.completeFns.fast,
      model: () => this.resolveModel("fast"),
      log: this.deps.log,
    });
  }

  thread(scope: ThreadScope): AgentThread {
    const key = threadScopeKey(scope);
    let thread = this.threads.get(key);
    if (!thread) {
      thread = new AgentThread({
        scope,
        deps: this.deps,
        resolveModel: this.resolveModel,
        getApiKey: () => accountCredential(this.options.account),
        completeFn: this.completeFns.fast,
        streamFn: this.streamFns.smart,
        thinkingLevel: this.thinking.smart,
        maxWindowTurns: this.options.maxWindowTurns,
      });
      this.threads.set(key, thread);
    }
    return thread;
  }

  async *sendTurn(scope: ThreadScope, input: SendTurnInput): AsyncGenerator<ThreadChunk> {
    yield* this.thread(scope).sendTurn(input);
    // A global thread is named after its first exchange (untitled is the only
    // condition: a titled thread is never sent again).
    if (scope.kind === "global") {
      const work: Promise<void> = this.titleThreads({ limit: 1, threadKey: threadScopeKey(scope) }).then(
        () => undefined,
        (error: unknown) => this.deps.log?.warn("Titling a thread after its turn failed", error),
      );
      this.titleWork.add(work);
      void work.finally(() => this.titleWork.delete(work));
    }
  }

  /**
   * Title untitled global threads (at most `limit` model calls): after a
   * global turn for that thread, and from idle upkeep for the rest. Not gated
   * by the memory policy — a title is presentation, not memory.
   */
  titleThreads(query: { limit: number; threadKey?: string; signal?: AbortSignal }): Promise<ThreadTitleReport> {
    return this.titler.run(query);
  }

  /** 等待所有线程的后台管道（记忆提炼 + 滚动摘要）排空。 */
  async flushBackgroundWork(): Promise<void> {
    await Promise.all([...this.threads.values()].map((thread) => thread.flushBackgroundWork()));
    await Promise.all(this.titleWork);
  }

  /** Invalidate cached context sessions; tool definitions refresh without this. */
  invalidateAgents(): void {
    for (const thread of this.threads.values()) thread.invalidateAgent();
  }

  /**
   * Drop one thread's live session, keeping its rolling summary: its saved
   * transcript changed under it (exchanges removed from beside the chat), and
   * the next turn starts again from what is saved.
   */
  resetThread(scope: ThreadScope): void {
    const key = threadScopeKey(scope);
    this.threads.get(key)?.dispose();
    this.threads.delete(key);
  }

  /** Drop one thread and its hidden rolling summary after the transcript is cleared. */
  async discardThread(scope: ThreadScope, clearInsights?: (threadKey: string) => Promise<void>): Promise<void> {
    const key = threadScopeKey(scope);
    this.threads.get(key)?.dispose();
    this.threads.delete(key);
    await (clearInsights ? clearInsights(key) : this.deps.conversations.clearInsights(key));
  }

  /**
   * 一次性快问（无线程、无记忆、无工具）：宿主的轻量 LLM 入口 ——
   * 产品侧用于插件的 `llm` 权限域。走 fast 档模型。
   *
   * 带 `schema` 时是结构化模式：指示模型只回 JSON、解析并对照 schema
   * 校验（structured.ts 的子集语义），首次失败携带违例清单重试一次，
   * 仍失败则抛出。返回的是已解析、已校验的对象。
   *
   * 带 `onText` 时流式回调文本增量（最终仍 resolve 完整文本）。流式与
   * schema 互斥——结构化答案没有可读的中间态。
   */
  async ask(input: OneShotInput & { schema?: never }): Promise<string>;
  async ask(input: OneShotInput & { schema: Record<string, unknown>; onText?: never }): Promise<unknown>;
  async ask(input: OneShotInput): Promise<unknown> {
    return askOneShot(input, {
      resolveModel: this.resolveModel,
      lookupModel: this.lookupModel,
      completeFns: this.completeFns,
      streamFns: this.streamFns,
      unthinking: this.unthinking,
      readingContextPolicy: this.deps.readingContextPolicy,
    });
  }

  async askDetailed(
    input: OneShotInput & { schema?: never },
  ): Promise<import("@read-aware/core").InferenceResult<string>>;
  async askDetailed(
    input: OneShotInput & { schema: Record<string, unknown>; onText?: never },
  ): Promise<import("@read-aware/core").InferenceResult>;
  async askDetailed(input: OneShotInput): Promise<import("@read-aware/core").InferenceResult> {
    return askOneShotDetailed(input, {
      resolveModel: this.resolveModel,
      lookupModel: this.lookupModel,
      completeFns: this.completeFns,
      streamFns: this.streamFns,
      unthinking: this.unthinking,
      readingContextPolicy: this.deps.readingContextPolicy,
    });
  }

  /**
   * 巩固批处理（doc §4 第 3 步）：衰减、去重合并、矛盾消解、book→global 升格。
   * 由宿主在空闲时调用（产品：空闲定时器；repl：`:consolidate` 命令）。
   */
  async consolidate(): Promise<ConsolidationReport> {
    const report = await this.runConsolidation(true);
    if (!report) throw new Error("forced consolidation unexpectedly skipped");
    return report;
  }

  /**
   * Each eligible idle tick checks durable revisions and decay eligibility.
   * An unchanged, not-yet-due store never causes another model call.
   */
  consolidateIfNeeded(): Promise<ConsolidationReport | null> {
    if (this.options.deps.memoryPolicy?.enabled() === false) return Promise.resolve(null);
    return this.runConsolidation(false);
  }

  /**
   * 章节读毕提炼（book_memory 投影 v1 的写管道；空闲节拍调用）。
   * `throughChapterHref` 是读者当前所在章——只提炼它之前的章节；缺失时
   * 仅已读完的书提炼全书。跑在 fast 档；报告已提交、失败和剩余章节。
   * 自动调用：欠账正文超过 AUTOMATIC_DIGEST_BACKLOG_CHARS 时整本跳过。
   */
  async digestBook(bookId: Id, options?: { throughChapterHref?: string; maxChapters?: number }): Promise<DigestReport> {
    return runMemoryBuild(this.options.deps, (operation) =>
      digestBookTick({
        deps: operation.protect(this.options.deps),
        complete: operation.complete(this.completeFns.fast),
        model: this.resolveModel("fast"),
        bookId,
        throughChapterHref: options?.throughChapterHref,
        maxChapters: options?.maxChapters,
        backlogChars: AUTOMATIC_DIGEST_BACKLOG_CHARS,
        signal: operation.signal,
      }),
    );
  }

  /**
   * 单次扫描一本书的图谱欠账；失败/无文本不阻塞后章，不在本次反复重试。
   * 宿主在阅读会话开始时调用——只要用户在读这本书，图就在后台建。
   * 欠账正文超过 AUTOMATIC_DIGEST_BACKLOG_CHARS 的书不预热：一章不试，
   * 报告 backlog-over-budget，留给读者显式发起的图谱任务。
   */
  async digestBookCatchUp(
    bookId: Id,
    options?: {
      throughChapterHref?: string;
      concurrency?: number;
      signal?: AbortSignal;
      onProgress?: (digestedSoFar: number) => void;
    },
  ): Promise<DigestReport> {
    return runMemoryBuild(
      this.options.deps,
      (operation) =>
        digestBookCatchUp({
          deps: operation.protect(this.options.deps),
          complete: operation.complete(this.completeFns.fast),
          model: this.resolveModel("fast"),
          bookId,
          throughChapterHref: options?.throughChapterHref,
          concurrency: options?.concurrency,
          backlogChars: AUTOMATIC_DIGEST_BACKLOG_CHARS,
          signal: operation.signal,
          onProgress: (count) => {
            operation.assertAllowed();
            options?.onProgress?.(count);
          },
        }),
      options?.signal,
    );
  }

  /** Public task execution uses the same queue and protected write lifetime as automatic upkeep. */
  async runBookGraphTask(
    input: import("../memory/book-graph-tasks").BookGraphTaskExecution & {
      resolveBoundary(): Promise<number | undefined>;
      /** Host-bound write port preserves the initiating task actor; never supplied by a model. */
      bookMemory?: RuntimeDeps["bookMemory"];
      /** Host-bound text reads may start extraction and must retain the same task source. */
      bookText?: RuntimeDeps["bookText"];
      classifyBookIfUnclassified?: RuntimeDeps["library"]["classifyBookIfUnclassified"];
    },
  ): Promise<DigestReport> {
    return runMemoryBuild(
      this.options.deps,
      (operation) =>
        digestBookTick({
          deps: operation.protect({
            ...this.options.deps,
            bookMemory: input.bookMemory ?? this.options.deps.bookMemory,
            bookText: input.bookText ?? this.options.deps.bookText,
            library: {
              ...this.options.deps.library,
              classifyBookIfUnclassified:
                input.classifyBookIfUnclassified ?? this.options.deps.library.classifyBookIfUnclassified,
            },
          }),
          complete: operation.complete(this.completeFns.fast),
          model: this.resolveModel("fast"),
          bookId: input.bookId,
          rebuild: input.rebuild,
          targets: input.targets,
          preparedDigest: input.preparedDigest,
          maxChapters: input.maxChapters,
          concurrency: 2,
          signal: operation.signal,
          onStarted: input.onStarted,
          onPlan: input.onPlan,
          onChapterAttempted: input.onChapterAttempted,
          onChapterCommitted: input.onChapterCommitted,
          onReport: input.onReport,
          resolveBoundary: operation.guard(input.resolveBoundary),
          checkChapter: operation.guard(async (index) => {
            const ceiling = await input.resolveBoundary();
            if (ceiling === undefined || index >= ceiling)
              throw new AppError("memory/conflict", "Reading boundary changed during graph generation");
          }),
        }),
      input.signal,
    );
  }

  private runConsolidation(force: boolean): Promise<ConsolidationReport | null> {
    if (this.consolidationWork) return this.consolidationWork;
    this.consolidationWork = runMemoryBuild(this.options.deps, async (operation) => {
      await operation.guard(() => this.flushBackgroundWork())();
      const snapshots = await operation.guard(() => this.options.deps.memory.snapshotMemories())();
      const now = this.options.now?.() ?? Date.now();
      let report: ConsolidationReport | null = null;
      if (force || this.consolidationCheckpoint.needed(snapshots, now)) {
        const pass = await operation.guard(() =>
          runConsolidationPass({
            log: this.options.deps.log,
            memory: operation.protect(this.options.deps).memory,
            complete: operation.complete(this.completeFns.fast),
            model: this.resolveModel("fast"),
            snapshots,
            now,
            // One model call per idle tick at most; an explicit request judges every batch.
            checkpoint: this.consolidationCheckpoint,
            judgeAll: force,
          }),
        )();
        report = pass.report;
      }
      const identity = await runIdentityConsolidation({
        deps: operation.protect(this.options.deps),
        complete: operation.complete(this.completeFns.fast),
        model: this.resolveModel("fast"),
        signal: operation.signal,
      });
      return identity.status === "skipped"
        ? report
        : { ...(report ?? { decayed: 0, forgotten: 0, merged: 0, promoted: 0 }), identity };
    }).finally(() => {
      this.consolidationWork = null;
    });
    return this.consolidationWork;
  }
}

export function createAgentRuntime(options: AgentRuntimeOptions): AgentRuntime {
  return new AgentRuntime(options);
}
