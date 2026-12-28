import type {
  ChatRequest,
  ChatStreamEvent,
  GlobalRunEvent,
  StartChatResponse,
} from "@squared-of-pi/shared";

const IDLE_WATCHDOG_MS = 90_000;
const GLOBAL_RECONNECT_DELAY_MS = 2_000;

/**
 * Start a background agent run on the server. The run is decoupled from any
 * browser SSE connection and continues even if the user switches sessions or
 * refreshes the page.
 */
export async function startChatRun(
  request: ChatRequest,
): Promise<StartChatResponse> {
  const response = await fetch("/api/chat/start", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(request),
  });
  const data = (await response.json().catch(() => ({}))) as StartChatResponse & {
    error?: string;
  };
  if (!response.ok) {
    throw new Error(data.error ?? `Request failed with HTTP ${response.status}`);
  }
  return data;
}

/**
 * Attach a viewer SSE stream to a specific session (`GET /api/sessions/:id/stream`).
 * Aborting `signal` ONLY detaches this local viewer and NEVER aborts the server run.
 * Includes a 90s idle watchdog and premature-EOF detection for unexpected drops.
 */
export async function attachSessionStream(
  sessionId: string,
  onEvent: (event: ChatStreamEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const internalController = new AbortController();
  let timedOut = false;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;

  const clearIdleTimer = () => {
    if (idleTimer !== null) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
  };

  const resetIdleTimer = () => {
    clearIdleTimer();
    idleTimer = setTimeout(() => {
      timedOut = true;
      internalController.abort();
    }, IDLE_WATCHDOG_MS);
  };

  const onCallerAbort = () => {
    clearIdleTimer();
    internalController.abort();
  };

  if (signal) {
    if (signal.aborted) {
      internalController.abort();
      return;
    }
    signal.addEventListener("abort", onCallerAbort, { once: true });
  }

  let receivedTerminal = false;

  try {
    resetIdleTimer();
    const response = await fetch(
      `/api/sessions/${encodeURIComponent(sessionId)}/stream`,
      {
        method: "GET",
        headers: { Accept: "text/event-stream" },
        signal: internalController.signal,
      },
    );

    if (!response.ok || !response.body) {
      throw new Error(`Stream failed with HTTP ${response.status}`);
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    try {
      while (true) {
        resetIdleTimer();
        const { value, done } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const frames = buffer.split("\n\n");
        buffer = frames.pop() ?? "";

        for (const frame of frames) {
          for (const line of frame.split("\n")) {
            if (!line.startsWith("data:")) continue;
            const raw = line.slice(5).trim();
            if (!raw) continue;
            const parsed = JSON.parse(raw) as ChatStreamEvent;
            if (parsed.type === "done" || parsed.type === "error") {
              receivedTerminal = true;
            }
            onEvent(parsed);
          }
        }
      }
    } finally {
      reader.releaseLock();
    }

    if (!receivedTerminal && !signal?.aborted && !timedOut) {
      onEvent({
        type: "error",
        message: "流式连接意外中断（后端可能已重启或超时），请点击「继续」恢复",
      });
    }
  } catch (err) {
    if (signal?.aborted) {
      return;
    }
    if (timedOut) {
      onEvent({
        type: "error",
        message: "流式连接超时（90秒未收到服务端心跳），请点击「继续」恢复",
      });
      return;
    }
    throw err;
  } finally {
    clearIdleTimer();
    signal?.removeEventListener("abort", onCallerAbort);
  }
}

/**
 * Subscribe to the lightweight global run-status SSE feed (`GET /api/events`)
 * with automatic reconnection so the sidebar reflects live background status.
 */
export function subscribeGlobalRunEvents(
  onEvent: (event: GlobalRunEvent) => void,
  signal?: AbortSignal,
  options?: { onReconnect?: () => void },
): () => void {
  let stopped = Boolean(signal?.aborted);
  let activeController: AbortController | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  const stop = () => {
    stopped = true;
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    activeController?.abort();
    activeController = null;
  };

  if (signal) {
    signal.addEventListener("abort", stop, { once: true });
  }

  const connect = async () => {
    let hasConnectedOnce = false;
    while (!stopped) {
      const controller = new AbortController();
      activeController = controller;
      try {
        const response = await fetch("/api/events", {
          method: "GET",
          headers: { Accept: "text/event-stream" },
          signal: controller.signal,
        });
        if (!response.ok || !response.body) {
          throw new Error(`Global events HTTP ${response.status}`);
        }
        if (hasConnectedOnce) {
          try {
            options?.onReconnect?.();
          } catch {
            // Never let reconnect hook error break the SSE stream loop
          }
        }
        hasConnectedOnce = true;
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        try {
          while (!stopped) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const frames = buffer.split("\n\n");
            buffer = frames.pop() ?? "";
            for (const frame of frames) {
              for (const line of frame.split("\n")) {
                if (!line.startsWith("data:")) continue;
                const raw = line.slice(5).trim();
                if (!raw) continue;
                const parsed = JSON.parse(raw) as GlobalRunEvent;
                onEvent(parsed);
              }
            }
          }
        } finally {
          reader.releaseLock();
        }
      } catch {
        // Ignore transient disconnect; reconnect below unless stopped
      } finally {
        if (activeController === controller) {
          activeController = null;
        }
      }

      if (stopped) break;
      await new Promise<void>((resolve) => {
        reconnectTimer = setTimeout(() => {
          reconnectTimer = null;
          resolve();
        }, GLOBAL_RECONNECT_DELAY_MS);
      });
    }
  };

  void connect();

  return () => {
    signal?.removeEventListener("abort", stop);
    stop();
  };
}
