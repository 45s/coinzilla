export function scenarioRunnerReconnectDelayMs(attempt: number): number {
  const normalizedAttempt = Number.isSafeInteger(attempt) ? Math.max(0, attempt) : 0;
  return Math.min(1_000 * (2 ** normalizedAttempt), 30_000);
}
