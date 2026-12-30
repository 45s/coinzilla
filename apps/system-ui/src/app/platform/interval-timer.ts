export interface IntervalTimerOptions {
  readonly callback: () => void;
  readonly intervalMs: number;
  readonly scheduleInterval?: (callback: () => void, intervalMs: number) => unknown;
  readonly cancelInterval?: (handle: unknown) => void;
}

export interface IntervalTimer {
  start(): void;
  stop(): void;
}

export function createIntervalTimer(options: IntervalTimerOptions): IntervalTimer {
  if (!Number.isFinite(options.intervalMs) || options.intervalMs <= 0) {
    throw new Error('Interval must be a positive finite number.');
  }

  const scheduleInterval = options.scheduleInterval
    ?? ((callback: () => void, intervalMs: number) => setInterval(callback, intervalMs));
  const cancelInterval = options.cancelInterval
    ?? ((handle: unknown) => clearInterval(handle as ReturnType<typeof setInterval>));

  let handle: unknown;
  let active = false;

  return {
    start(): void {
      if (active) {
        return;
      }
      handle = scheduleInterval(options.callback, options.intervalMs);
      active = true;
    },
    stop(): void {
      if (!active) {
        return;
      }
      cancelInterval(handle);
      handle = undefined;
      active = false;
    },
  };
}
