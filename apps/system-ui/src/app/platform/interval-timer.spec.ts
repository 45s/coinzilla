import { describe, expect, it, vi } from 'vitest';

import { createIntervalTimer } from './interval-timer';

interface ScheduledInterval {
  readonly id: number;
  readonly callback: () => void;
  readonly delayMs: number;
}

function createScheduler() {
  let nextId = 1;
  const tasks: ScheduledInterval[] = [];
  const scheduleInterval = vi.fn((callback: () => void, delayMs: number) => {
    const task = { id: nextId++, callback, delayMs };
    tasks.push(task);
    return task.id;
  });
  const cancelInterval = vi.fn((handle: unknown) => {
    const index = tasks.findIndex((task) => task.id === handle);
    if (index >= 0) tasks.splice(index, 1);
  });
  return { tasks, scheduleInterval, cancelInterval };
}

describe('interval timer infrastructure adapter', () => {
  it('starts once, invokes the callback, and stops idempotently', () => {
    const callback = vi.fn();
    const scheduler = createScheduler();
    const timer = createIntervalTimer({
      callback,
      intervalMs: 60_000,
      scheduleInterval: scheduler.scheduleInterval,
      cancelInterval: scheduler.cancelInterval,
    });

    timer.start();
    timer.start();
    expect(scheduler.scheduleInterval, 'Repeated start calls must not create duplicate intervals.').toHaveBeenCalledTimes(1);
    const task = scheduler.tasks[0];
    expect(task, 'Starting the timer must schedule an interval task.').not.toBeUndefined();
    if (!task) return;
    expect(task.delayMs, 'The timer must preserve the requested interval.').toBe(60_000);
    task.callback();
    expect(callback, 'The interval callback must be forwarded to the scheduler.').toHaveBeenCalledTimes(1);
    timer.stop();
    timer.stop();
    expect(scheduler.cancelInterval, 'Stopping the timer must cancel its scheduled interval exactly once.').toHaveBeenCalledWith(task.id);
  });

  it('can restart after stopping', () => {
    const callback = vi.fn();
    const scheduler = createScheduler();
    const timer = createIntervalTimer({
      callback,
      intervalMs: 1_000,
      scheduleInterval: scheduler.scheduleInterval,
      cancelInterval: scheduler.cancelInterval,
    });

    timer.start();
    timer.stop();
    timer.start();
    expect(scheduler.scheduleInterval, 'A stopped timer must be able to start a new interval.').toHaveBeenCalledTimes(2);
    timer.stop();
  });

  it('rejects non-positive or non-finite intervals', () => {
    expect(
      () => createIntervalTimer({ callback: () => undefined, intervalMs: 0 }),
      'A zero-length interval must be rejected to avoid a busy timer.',
    ).toThrow('Interval must be a positive finite number.');
    expect(
      () => createIntervalTimer({ callback: () => undefined, intervalMs: Number.NaN }),
      'A non-finite interval must be rejected.',
    ).toThrow('Interval must be a positive finite number.');
  });
});
