import { describe, expect, it, vi } from 'vitest';

import { createReconnectingWebSocket } from './reconnecting-websocket';

interface ScheduledTask {
  readonly id: number;
  readonly callback: () => void;
  readonly delay: number;
}

class FakeSocket {
  readyState = 0;
  readonly closeCalls: Array<{ code?: number; reason?: string }> = [];
  private readonly listeners = new Map<string, EventListenerOrEventListenerObject[]>();

  addEventListener(type: string, listener: EventListenerOrEventListenerObject): void {
    const listeners = this.listeners.get(type) ?? [];
    listeners.push(listener);
    this.listeners.set(type, listeners);
  }

  open(): void {
    this.readyState = 1;
    this.emit('open', new Event('open'));
  }

  message(data: string): void {
    this.emit('message', { data } as MessageEvent);
  }

  close(code?: number, reason?: string): void {
    this.closeCalls.push({ code, reason });
    this.readyState = 3;
    this.emit('close', { code: code ?? 1000, reason: reason ?? '' } as CloseEvent);
  }

  error(): void {
    this.emit('error', new Event('error'));
  }

  private emit(type: string, event: Event): void {
    for (const listener of this.listeners.get(type) ?? []) {
      if (typeof listener === 'function') {
        listener(event);
      } else {
        listener.handleEvent(event);
      }
    }
  }
}

function createScheduler() {
  let nextId = 1;
  const tasks: ScheduledTask[] = [];
  const scheduleTimeout = vi.fn((callback: () => void, delay: number) => {
    const task = { id: nextId++, callback, delay };
    tasks.push(task);
    return task.id;
  });
  const cancelTimeout = vi.fn((handle: unknown) => {
    const index = tasks.findIndex((task) => task.id === handle);
    if (index >= 0) {
      tasks.splice(index, 1);
    }
  });
  const runNext = (): void => {
    const task = tasks.shift();
    task?.callback();
  };
  return { tasks, scheduleTimeout, cancelTimeout, runNext };
}

describe('reconnecting WebSocket infrastructure adapter', () => {
  it('forwards only current socket open and message events', () => {
    const socket = new FakeSocket();
    const onOpen = vi.fn();
    const onMessage = vi.fn();
    const scheduler = createScheduler();
    const client = createReconnectingWebSocket({
      createSocket: () => socket as unknown as WebSocket,
      reconnectDelayMs: () => 250,
      scheduleTimeout: scheduler.scheduleTimeout,
      cancelTimeout: scheduler.cancelTimeout,
      onOpen,
      onMessage,
    });

    client.start();
    socket.open();
    socket.message('snapshot');
    expect(onOpen, 'The adapter must report the current socket opening and its retry attempt.').toHaveBeenCalledWith(socket, 0);
    expect(onMessage, 'The adapter must forward current socket messages without parsing feature payloads.').toHaveBeenCalledWith(
      socket,
      expect.objectContaining({ data: 'snapshot' }),
    );

    socket.close();
    socket.message('late');
    expect(onMessage, 'Events from a closed socket must be ignored after reconnect begins.').toHaveBeenCalledTimes(1);
    expect(scheduler.tasks[0]?.delay, 'The first failed connection must use the configured reconnect delay.').toBe(250);
  });

  it('uses bounded retry delays and resets backoff only when requested', () => {
    const sockets: FakeSocket[] = [];
    const scheduler = createScheduler();
    const client = createReconnectingWebSocket({
      createSocket: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket as unknown as WebSocket;
      },
      reconnectDelayMs: (attempt) => [100, 200, 300][Math.min(attempt, 2)] ?? 300,
      resetBackoffOnOpen: false,
      scheduleTimeout: scheduler.scheduleTimeout,
      cancelTimeout: scheduler.cancelTimeout,
    });

    client.start();
    sockets[0]!.close();
    expect(scheduler.tasks[0]?.delay, 'The first reconnect must use the first configured delay.').toBe(100);
    scheduler.runNext();
    sockets[1]!.open();
    sockets[1]!.close();
    expect(scheduler.tasks[0]?.delay, 'A reconnect without a snapshot reset must advance the backoff.').toBe(200);
    client.resetBackoff();
    scheduler.runNext();
    sockets[2]!.open();
    sockets[2]!.close();
    expect(scheduler.tasks[0]?.delay, 'An explicit successful-snapshot reset must return backoff to its first delay.').toBe(100);
  });

  it('cancels pending reconnect work when stopped after a socket closes', () => {
    const socket = new FakeSocket();
    const scheduler = createScheduler();
    const client = createReconnectingWebSocket({
      createSocket: () => socket as unknown as WebSocket,
      reconnectDelayMs: () => 500,
      scheduleTimeout: scheduler.scheduleTimeout,
      cancelTimeout: scheduler.cancelTimeout,
    });

    client.start();
    socket.close();
    const pending = scheduler.tasks[0];
    client.stop();
    expect(scheduler.cancelTimeout, 'Stopping the adapter must cancel its pending reconnect timer.').toHaveBeenCalledWith(pending?.id);
    scheduler.runNext();
    expect(client.currentSocket, 'A stopped adapter must not create another socket.').toBeNull();
    expect(socket.closeCalls, 'Stopping after a socket has already closed must not close that socket again.').toHaveLength(1);
  });

  it('closes the current socket on request and lets the adapter schedule its normal reconnect', () => {
    const socket = new FakeSocket();
    const scheduler = createScheduler();
    const client = createReconnectingWebSocket({
      createSocket: () => socket as unknown as WebSocket,
      reconnectDelayMs: () => 350,
      scheduleTimeout: scheduler.scheduleTimeout,
      cancelTimeout: scheduler.cancelTimeout,
    });

    client.start();
    client.closeCurrentSocket();

    expect(socket.closeCalls).toEqual([{ code: undefined, reason: undefined }]);
    expect(scheduler.tasks[0]?.delay).toBe(350);
  });

  it('closes an active socket with the configured reason when stopped', () => {
    const socket = new FakeSocket();
    const scheduler = createScheduler();
    const client = createReconnectingWebSocket({
      createSocket: () => socket as unknown as WebSocket,
      reconnectDelayMs: () => 500,
      scheduleTimeout: scheduler.scheduleTimeout,
      cancelTimeout: scheduler.cancelTimeout,
      closeCode: 1000,
      closeReason: 'page destroyed',
    });

    client.start();
    client.stop();
    expect(socket.closeCalls, 'Stopping the adapter must close the active socket with the configured reason.').toEqual([
      { code: 1000, reason: 'page destroyed' },
    ]);
  });

  it('reports socket-construction failures and schedules a retry', () => {
    const scheduler = createScheduler();
    const onConnectError = vi.fn();
    const client = createReconnectingWebSocket({
      createSocket: () => {
        throw new Error('socket unavailable');
      },
      reconnectDelayMs: () => 125,
      scheduleTimeout: scheduler.scheduleTimeout,
      cancelTimeout: scheduler.cancelTimeout,
      onConnectError,
    });

    client.start();
    expect(onConnectError, 'A socket factory failure must be reported to the feature adapter.').toHaveBeenCalledWith(
      expect.objectContaining({ message: 'socket unavailable' }),
    );
    expect(scheduler.tasks[0]?.delay, 'A socket factory failure must use the normal reconnect schedule.').toBe(125);
  });
});
