import { afterEach, describe, expect, it, vi } from 'vitest';

import { createDebouncedTask } from './debounced-task';

describe('debounced task infrastructure adapter', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('runs once after the most recent scheduled call', () => {
    vi.useFakeTimers();
    const task = vi.fn();
    const debounced = createDebouncedTask({ delayMs: 250, task });

    debounced.schedule();
    vi.advanceTimersByTime(100);
    debounced.schedule();
    vi.advanceTimersByTime(249);
    expect(task, 'A debounced task must not run before its latest delay expires.').not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(task, 'Repeated schedules must coalesce into one task execution.').toHaveBeenCalledTimes(1);
  });

  it('cancels pending execution', () => {
    vi.useFakeTimers();
    const task = vi.fn();
    const debounced = createDebouncedTask({ delayMs: 100, task });

    debounced.schedule();
    debounced.cancel();
    vi.advanceTimersByTime(100);
    expect(task, 'A cancelled debounced task must not execute.').not.toHaveBeenCalled();
  });
});
