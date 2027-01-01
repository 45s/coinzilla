export interface ReconnectingWebSocketOptions {
  readonly createSocket: () => WebSocket;
  readonly reconnectDelayMs: (attempt: number) => number;
  readonly resetBackoffOnOpen?: boolean;
  readonly closeCode?: number;
  readonly closeReason?: string;
  readonly onOpen?: (socket: WebSocket, attempt: number) => void;
  readonly onMessage?: (socket: WebSocket, event: MessageEvent) => void;
  readonly onClose?: (socket: WebSocket, event: CloseEvent) => void;
  readonly onError?: (socket: WebSocket, event: Event) => void;
  readonly onReconnectScheduled?: (attempt: number, delayMs: number) => void;
  readonly onReconnectAttempt?: (attempt: number) => void;
  readonly onConnectError?: (error: unknown) => void;
  readonly scheduleTimeout?: (callback: () => void, delayMs: number) => unknown;
  readonly cancelTimeout?: (handle: unknown) => void;
}

export interface ReconnectingWebSocketClient {
  readonly currentSocket: WebSocket | null;
  start(): void;
  stop(): void;
  resetBackoff(): void;
  closeCurrentSocket(): void;
}

export function createReconnectingWebSocket(
  options: ReconnectingWebSocketOptions,
): ReconnectingWebSocketClient {
  const scheduleTimeout = options.scheduleTimeout
    ?? ((callback: () => void, delayMs: number) => setTimeout(callback, delayMs));
  const cancelTimeout = options.cancelTimeout
    ?? ((handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>));

  let currentSocket: WebSocket | null = null;
  let reconnectTimer: unknown;
  let hasReconnectTimer = false;
  let reconnectAttempt = 0;
  let started = false;
  let stopped = false;

  const isCurrentSocket = (socket: WebSocket): boolean => currentSocket === socket && !stopped;

  const clearReconnectTimer = (): void => {
    if (!hasReconnectTimer) {
      return;
    }
    cancelTimeout(reconnectTimer);
    reconnectTimer = undefined;
    hasReconnectTimer = false;
  };

  const scheduleReconnect = (): void => {
    if (stopped || hasReconnectTimer) {
      return;
    }
    const attempt = reconnectAttempt;
    const configuredDelay = options.reconnectDelayMs(attempt);
    const delayMs = Number.isFinite(configuredDelay) ? Math.max(0, configuredDelay) : 0;
    reconnectAttempt = attempt + 1;
    options.onReconnectScheduled?.(attempt, delayMs);
    reconnectTimer = scheduleTimeout(() => {
      reconnectTimer = undefined;
      hasReconnectTimer = false;
      if (stopped) {
        return;
      }
      options.onReconnectAttempt?.(reconnectAttempt);
      connect();
    }, delayMs);
    hasReconnectTimer = true;
  };

  const connect = (): void => {
    if (stopped || currentSocket !== null) {
      return;
    }

    let socket: WebSocket;
    try {
      socket = options.createSocket();
    } catch (error) {
      options.onConnectError?.(error);
      scheduleReconnect();
      return;
    }

    currentSocket = socket;
    const attempt = reconnectAttempt;
    socket.addEventListener('open', () => {
      if (!isCurrentSocket(socket)) {
        return;
      }
      if (options.resetBackoffOnOpen === true) {
        reconnectAttempt = 0;
      }
      options.onOpen?.(socket, attempt);
    });
    socket.addEventListener('message', (event: MessageEvent) => {
      if (isCurrentSocket(socket)) {
        options.onMessage?.(socket, event);
      }
    });
    socket.addEventListener('error', (event: Event) => {
      if (!isCurrentSocket(socket)) {
        return;
      }
      options.onError?.(socket, event);
      if (socket.readyState < 2) {
        socket.close();
      }
    });
    socket.addEventListener('close', (event: CloseEvent) => {
      if (!isCurrentSocket(socket)) {
        return;
      }
      currentSocket = null;
      options.onClose?.(socket, event);
      scheduleReconnect();
    });
  };

  return {
    get currentSocket(): WebSocket | null {
      return currentSocket;
    },
    start(): void {
      if (started || stopped) {
        return;
      }
      started = true;
      connect();
    },
    stop(): void {
      if (stopped) {
        return;
      }
      stopped = true;
      clearReconnectTimer();
      const socket = currentSocket;
      currentSocket = null;
      if (socket !== null && socket.readyState < 2) {
        if (options.closeCode === undefined) {
          socket.close();
        } else {
          socket.close(options.closeCode, options.closeReason ?? '');
        }
      }
    },
    resetBackoff(): void {
      reconnectAttempt = 0;
    },
    closeCurrentSocket(): void {
      currentSocket?.close();
    },
  };
}
