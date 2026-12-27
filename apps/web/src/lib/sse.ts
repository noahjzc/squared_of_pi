import type { ChatRequest, ChatStreamEvent } from "@squared-of-pi/shared";

const IDLE_WATCHDOG_MS = 90_000;

/**
 * Minimal SSE client over fetch() with idle-timeout watchdog and premature-EOF
 * detection so a dropped proxy socket or backend restart never freezes the UI.
 */
export async function streamChat(
  request: ChatRequest,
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
    } else {
      signal.addEventListener("abort", onCallerAbort, { once: true });
    }
  }

  let receivedTerminal = false;

  try {
    resetIdleTimer();
    const response = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(request),
      signal: internalController.signal,
    });

    if (!response.ok || !response.body) {
      throw new Error(`Request failed with HTTP ${response.status}`);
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
