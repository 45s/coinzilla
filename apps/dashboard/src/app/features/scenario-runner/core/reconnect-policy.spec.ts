import { describe, expect, it } from 'vitest';

import { scenarioRunnerReconnectDelayMs } from './reconnect-policy';

describe('scenarioRunnerReconnectDelayMs', () => {
  it('uses bounded exponential delays and normalizes invalid attempts', () => {
    expect(scenarioRunnerReconnectDelayMs(0)).toBe(1_000);
    expect(scenarioRunnerReconnectDelayMs(1)).toBe(2_000);
    expect(scenarioRunnerReconnectDelayMs(5)).toBe(30_000);
    expect(scenarioRunnerReconnectDelayMs(100)).toBe(30_000);
    expect(scenarioRunnerReconnectDelayMs(-1)).toBe(1_000);
    expect(scenarioRunnerReconnectDelayMs(Number.NaN)).toBe(1_000);
  });
});
