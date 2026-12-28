import type { AgentSessionEvent } from "@earendil-works/pi-coding-agent";
import type {
  ActiveRunSnapshot,
  ChatImageAttachment,
  ChatMessage,
  ChatStreamEvent,
  ChatStreamPhase,
  GlobalRunEvent,
  SessionRunStatus,
  SessionRunSummary,
} from "@squared-of-pi/shared";
import { createChatRunLogger } from "./logger.js";

const MAX_IMAGES_PER_PROMPT = 4;
const MAX_IMAGE_BASE64_BYTES = 5 * 1024 * 1024;
const ALLOWED_IMAGE_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
]);

export function validateChatImages(
  rawImages?: ChatImageAttachment[],
): ChatImageAttachment[] | undefined {
  if (!rawImages || rawImages.length === 0) return undefined;
  if (!Array.isArray(rawImages)) {
    throw new Error("images must be an array");
  }
  if (rawImages.length > MAX_IMAGES_PER_PROMPT) {
    throw new Error(`Too many images (max ${MAX_IMAGES_PER_PROMPT} per prompt)`);
  }
  const validated: ChatImageAttachment[] = [];
  for (const img of rawImages) {
    if (!img || typeof img !== "object") {
      throw new Error("Invalid image attachment");
    }
    const mimeType =
      typeof img.mimeType === "string" ? img.mimeType.trim().toLowerCase() : "";
    if (!ALLOWED_IMAGE_MIMES.has(mimeType)) {
      throw new Error(
        `Unsupported image type "${mimeType}". Allowed: image/png, image/jpeg, image/webp, image/gif`,
      );
    }
    const data = typeof img.data === "string" ? img.data.trim() : "";
    if (!data) {
      throw new Error("Image attachment data is empty");
    }
    if (data.length > MAX_IMAGE_BASE64_BYTES) {
      throw new Error("Image attachment exceeds 5MB base64 size limit");
    }
    validated.push({
      data,
      mimeType,
      ...(typeof img.name === "string" && img.name.trim()
        ? { name: img.name.trim().slice(0, 120) }
        : {}),
    });
  }
  return validated;
}

export interface RunnableSession {
  readonly sessionId: string;
  readonly model?: { provider: string; id: string } | null;
  readonly messages: ReadonlyArray<unknown>;
  subscribe(listener: (event: AgentSessionEvent) => void): () => void;
  prompt(
    text: string,
    options?: {
      images?: Array<{ type: "image"; data: string; mimeType: string }>;
    },
  ): Promise<void>;
  followUp(text: string): Promise<unknown>;
  abort(): Promise<void>;
}

export interface RunManagerHooks {
  extractMessages: (session: RunnableSession) => ChatMessage[];
  formatToolArgs: (args: unknown) => string | undefined;
  formatToolResult: (result: unknown) => string | undefined;
  touchSession?: (sessionId: string) => void;
}

export class RunConflictError extends Error {
  constructor(sessionId: string) {
    super(`Session ${sessionId} already has an active run`);
    this.name = "RunConflictError";
  }
}

export interface RunFinishResult {
  sessionId: string;
  runId: string;
  status: SessionRunStatus;
  aborted: boolean;
  manualAbort: boolean;
  maxTurnsReached: boolean;
  error?: string;
  assistantText: string;
  toolCount: number;
}

export interface StartRunOptions {
  maxTurns?: number;
  images?: ChatImageAttachment[];
  onFinished?: (result: RunFinishResult) => void;
}

interface ActiveRun {
  runId: string;
  sessionId: string;
  session: RunnableSession;
  userPrompt: string;
  userImages?: ChatImageAttachment[];
  status: SessionRunStatus;
  aborted: boolean;
  manualAbort: boolean;
  maxTurnsReached: boolean;
  phase?: ChatStreamPhase;
  phaseDetail?: string;
  startedAt: string;
  finishedAt?: string;
  error?: string;
  draftAssistant: ChatMessage;
  committedMessageCount: number;
  subscribers: Set<(event: ChatStreamEvent) => void>;
  completion: Promise<void>;
}

function cloneAssistantMessage(msg: ChatMessage): ChatMessage {
  return {
    ...msg,
    ...(msg.tools ? { tools: msg.tools.map((t) => ({ ...t })) } : {}),
  };
}

export class RunManager {
  private readonly activeRuns = new Map<string, ActiveRun>();
  private readonly globalSubscribers = new Set<
    (event: GlobalRunEvent) => void
  >();
  private hooks: RunManagerHooks;

  constructor(hooks?: Partial<RunManagerHooks>) {
    this.hooks = {
      extractMessages: hooks?.extractMessages ?? (() => []),
      formatToolArgs: hooks?.formatToolArgs ?? (() => undefined),
      formatToolResult: hooks?.formatToolResult ?? (() => undefined),
      touchSession: hooks?.touchSession,
    };
  }

  configureHooks(hooks: RunManagerHooks): void {
    this.hooks = hooks;
  }

  isSessionRunning(sessionId: string): boolean {
    return this.activeRuns.get(sessionId)?.status === "running";
  }

  getRunSummary(sessionId: string): SessionRunSummary | undefined {
    const run = this.activeRuns.get(sessionId);
    if (!run) return undefined;
    return this.toRunSummary(run);
  }

  getActiveRunSnapshot(sessionId: string): ActiveRunSnapshot | undefined {
    const run = this.activeRuns.get(sessionId);
    if (!run || run.status !== "running") return undefined;
    return {
      runId: run.runId,
      userPrompt: run.userPrompt,
      ...(run.userImages ? { userImages: run.userImages } : {}),
      assistant: cloneAssistantMessage(run.draftAssistant),
      ...(run.phase ? { phase: run.phase } : {}),
      ...(run.phaseDetail ? { detail: run.phaseDetail } : {}),
    };
  }

  getCommittedMessageCount(sessionId: string): number | undefined {
    const run = this.activeRuns.get(sessionId);
    if (!run || run.status !== "running") return undefined;
    return run.committedMessageCount;
  }

  clearSessionRun(sessionId: string): void {
    const run = this.activeRuns.get(sessionId);
    if (run) {
      run.subscribers.clear();
      this.activeRuns.delete(sessionId);
    }
  }

  waitForRun(sessionId: string): Promise<void> | undefined {
    return this.activeRuns.get(sessionId)?.completion;
  }

  subscribeGlobalRuns(listener: (event: GlobalRunEvent) => void): () => void {
    this.globalSubscribers.add(listener);
    return () => {
      this.globalSubscribers.delete(listener);
    };
  }

  emitGlobalEvent(event: GlobalRunEvent): void {
    for (const subscriber of Array.from(this.globalSubscribers)) {
      try {
        subscriber(event);
      } catch {
        this.globalSubscribers.delete(subscriber);
      }
    }
  }

  /**
   * Reactive Wakeup Mailbox:
   * - If the session is currently running, queue `notificationText` via Pi's
   *   `session.followUp()` so it is processed seamlessly after the current turn.
   * - If the session is idle, resolve it and start a background run automatically.
   * - If the session no longer exists, return "skipped".
   */
  async notifySession(
    sessionId: string,
    notificationText: string,
    resolveSession: () => Promise<RunnableSession | null>,
    options?: StartRunOptions,
  ): Promise<"woke" | "queued" | "skipped"> {
    const active = this.activeRuns.get(sessionId);
    if (active && active.status === "running") {
      await active.session.followUp(notificationText);
      return "queued";
    }

    const session = await resolveSession();
    if (!session) {
      return "skipped";
    }

    try {
      this.startRun(session, notificationText, options);
      return "woke";
    } catch (err) {
      if (err instanceof RunConflictError) {
        const raced = this.activeRuns.get(sessionId);
        if (raced && raced.status === "running") {
          await raced.session.followUp(notificationText);
          return "queued";
        }
      }
      throw err;
    }
  }

  startRun(
    session: RunnableSession,
    prompt: string,
    options?: StartRunOptions,
  ): string {
    const sessionId = session.sessionId;
    const existing = this.activeRuns.get(sessionId);
    if (existing && existing.status === "running") {
      throw new RunConflictError(sessionId);
    }

    const runId = Math.random().toString(36).slice(2, 10);
    const committedMessageCount = this.hooks.extractMessages(session).length;
    const logger = createChatRunLogger(runId);

    logger.logPrompt({
      prompt,
      model: session.model
        ? `${session.model.provider}/${session.model.id}`
        : null,
      historyCount: session.messages.length,
    });

    const draftAssistant: ChatMessage = {
      id: `run-${runId}-assistant`,
      role: "assistant",
      content: "",
      tools: [],
    };

    let resolveCompletion!: () => void;
    const completion = new Promise<void>((resolve) => {
      resolveCompletion = resolve;
    });

    const validatedImages = validateChatImages(options?.images);
    const run: ActiveRun = {
      runId,
      sessionId,
      session,
      userPrompt: prompt,
      ...(validatedImages ? { userImages: validatedImages } : {}),
      status: "running",
      aborted: false,
      manualAbort: false,
      maxTurnsReached: false,
      startedAt: new Date().toISOString(),
      draftAssistant,
      committedMessageCount,
      subscribers: new Set(),
      completion,
    };

    this.activeRuns.set(sessionId, run);
    this.emitGlobalRunUpdate(run);

    const emitPhase = (phase: ChatStreamPhase, detail?: string) => {
      if (run.phase === phase && run.phaseDetail === detail) return;
      run.phase = phase;
      run.phaseDetail = detail;
      this.broadcastToRun(run, {
        type: "status",
        phase,
        ...(detail ? { detail } : {}),
      });
      this.emitGlobalRunUpdate(run);
    };

    let turnCount = 0;
    const maxTurns = options?.maxTurns;

    const unsubscribeSession = session.subscribe((event) => {
      logger.logEvent(event);

      if (event.type === "turn_start") {
        if (run.aborted) {
          void session.abort();
          return;
        }
        turnCount += 1;
        if (maxTurns && turnCount > maxTurns && !run.maxTurnsReached) {
          run.maxTurnsReached = true;
          run.aborted = true;
          const limitMsg = `Reached maxTurns limit (${maxTurns})`;
          run.error = limitMsg;
          run.draftAssistant.error = limitMsg;
          void session.abort();
        }
        return;
      }

      if (event.type === "message_update") {
        const ame = event.assistantMessageEvent;
        if (ame.type === "thinking_start") {
          emitPhase("thinking");
        } else if (ame.type === "thinking_delta") {
          emitPhase("thinking");
          run.draftAssistant.thinking =
            (run.draftAssistant.thinking ?? "") + ame.delta;
          this.broadcastToRun(run, {
            type: "thinking_delta",
            delta: ame.delta,
          });
        } else if (ame.type === "text_start") {
          emitPhase("responding");
        } else if (ame.type === "text_delta") {
          emitPhase("responding");
          run.draftAssistant.content += ame.delta;
          this.broadcastToRun(run, {
            type: "text_delta",
            delta: ame.delta,
          });
        }
      } else if (event.type === "tool_execution_start") {
        emitPhase("tool", event.toolName);
        const args = this.hooks.formatToolArgs(event.args);
        run.draftAssistant.tools = [
          ...(run.draftAssistant.tools ?? []),
          {
            toolCallId: event.toolCallId,
            toolName: event.toolName,
            status: "running",
            args,
          },
        ];
        this.broadcastToRun(run, {
          type: "tool_start",
          toolCallId: event.toolCallId,
          toolName: event.toolName,
          args,
        });
      } else if (event.type === "tool_execution_end") {
        const result = this.hooks.formatToolResult(event.result);
        run.draftAssistant.tools = (run.draftAssistant.tools ?? []).map((t) =>
          t.toolCallId === event.toolCallId
            ? {
                ...t,
                status: event.isError ? "error" : "done",
                result,
                durationMs: event.durationMs,
              }
            : t,
        );
        this.broadcastToRun(run, {
          type: "tool_end",
          toolCallId: event.toolCallId,
          toolName: event.toolName,
          isError: event.isError,
          result,
          durationMs: event.durationMs,
        });
      } else if (event.type === "compaction_start") {
        emitPhase("compacting", event.reason);
      } else if (event.type === "auto_retry_start") {
        emitPhase(
          "retrying",
          `第 ${event.attempt}/${event.maxAttempts} 次重试...`,
        );
      } else if (event.type === "message_end") {
        const msg = event.message as Record<string, unknown>;
        if (msg.role === "assistant" && msg.stopReason === "error") {
          const message =
            typeof msg.errorMessage === "string" && msg.errorMessage
              ? msg.errorMessage
              : "Model request returned stopReason=error";
          run.error = message;
          run.draftAssistant.error = message;
          this.broadcastToRun(run, { type: "error", message });
        }
      }
    });

    void (async () => {
      try {
        const promptOpts = validatedImages
          ? {
              images: validatedImages.map((img) => ({
                type: "image" as const,
                data: img.data,
                mimeType: img.mimeType,
              })),
            }
          : undefined;
        await session.prompt(prompt, promptOpts);
        this.hooks.touchSession?.(sessionId);
        run.status = run.aborted ? "aborted" : run.error ? "error" : "done";
        run.finishedAt = new Date().toISOString();
        run.phase = undefined;
        run.phaseDetail = undefined;
        this.broadcastToRun(run, { type: "done", aborted: run.aborted });
      } catch (err) {
        const message =
          err instanceof Error ? err.message : "Failed to run agent prompt";
        logger.logError(message);
        run.error = message;
        run.draftAssistant.error = message;
        run.status = run.aborted ? "aborted" : "error";
        run.finishedAt = new Date().toISOString();
        run.phase = undefined;
        run.phaseDetail = undefined;
        this.broadcastToRun(run, { type: "error", message });
      } finally {
        unsubscribeSession();
        run.subscribers.clear();
        this.emitGlobalRunUpdate(run);
        if (options?.onFinished) {
          try {
            options.onFinished({
              sessionId: run.sessionId,
              runId: run.runId,
              status: run.status,
              aborted: run.aborted,
              manualAbort: run.manualAbort,
              maxTurnsReached: run.maxTurnsReached,
              error: run.error,
              assistantText: run.draftAssistant.content,
              toolCount: run.draftAssistant.tools?.length ?? 0,
            });
          } catch {
            // Never crash run completion on callback error
          }
        }
        resolveCompletion();
      }
    })();

    return runId;
  }

  /**
   * Attach an SSE viewer to a session. Disconnecting the returned cleanup
   * ONLY removes this subscriber and NEVER aborts the running session.
   */
  attachSessionStream(
    sessionId: string,
    listener: (event: ChatStreamEvent) => void,
  ): () => void {
    const run = this.activeRuns.get(sessionId);
    if (!run) {
      listener({ type: "done", aborted: false });
      return () => {};
    }

    if (run.status === "running") {
      listener({
        type: "run_snapshot",
        runId: run.runId,
        userPrompt: run.userPrompt,
        ...(run.userImages ? { userImages: run.userImages } : {}),
        assistant: cloneAssistantMessage(run.draftAssistant),
        ...(run.phase ? { phase: run.phase } : {}),
        ...(run.phaseDetail ? { detail: run.phaseDetail } : {}),
      });
      run.subscribers.add(listener);
      return () => {
        run.subscribers.delete(listener);
      };
    }

    if (run.status === "error") {
      listener({
        type: "error",
        message: run.error ?? "Failed to run agent prompt",
      });
      return () => {};
    }

    listener({ type: "done", aborted: run.status === "aborted" });
    return () => {};
  }

  async abortSessionRun(sessionId: string): Promise<boolean> {
    const run = this.activeRuns.get(sessionId);
    if (!run || run.status !== "running") {
      return false;
    }
    run.aborted = true;
    run.manualAbort = true;
    await run.session.abort();
    return true;
  }

  private toRunSummary(run: ActiveRun): SessionRunSummary {
    return {
      runId: run.runId,
      status: run.status,
      ...(run.phase ? { phase: run.phase } : {}),
      ...(run.phaseDetail ? { detail: run.phaseDetail } : {}),
      startedAt: run.startedAt,
      ...(run.finishedAt ? { finishedAt: run.finishedAt } : {}),
      ...(run.error ? { error: run.error } : {}),
    };
  }

  private broadcastToRun(run: ActiveRun, event: ChatStreamEvent): void {
    for (const subscriber of Array.from(run.subscribers)) {
      try {
        subscriber(event);
      } catch {
        run.subscribers.delete(subscriber);
      }
    }
  }

  private emitGlobalRunUpdate(run: ActiveRun): void {
    this.emitGlobalEvent({
      type: "run_update",
      sessionId: run.sessionId,
      runState: this.toRunSummary(run),
    });
  }
}

export const runManager = new RunManager();
