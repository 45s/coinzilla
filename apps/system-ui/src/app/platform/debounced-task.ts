export interface DebouncedTask {
  schedule(): void;
  cancel(): void;
}

/** Coalesces repeated infrastructure events without tying the caller to browser or Angular timers. */
export function createDebouncedTask({ delayMs, task }: {
  readonly delayMs: number;
  readonly task: () => void;
}): DebouncedTask {
  let timer: ReturnType<typeof setTimeout> | null = null;
  return {
    schedule: () => {
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        task();
      }, delayMs);
    },
    cancel: () => {
      if (timer === null) return;
      clearTimeout(timer);
      timer = null;
    },
  };
}
