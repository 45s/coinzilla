import { describe, expect, it } from 'vitest';

import { describeTradingHistoryRequestError } from './describe-error';

describe('trading-history unavailable diagnostics', () => {
  it('explains that HTTP 503 means persisted history storage is unavailable, not an empty result', () => {
    const message = describeTradingHistoryRequestError({ status: 503 });
    expect(
      message,
      'HTTP 503 must identify the unavailable persisted-history dependency and point to its startup diagnostic.',
    ).toContain('Persisted trading-history storage is unavailable');
    expect(
      message,
      'HTTP 503 must direct operators to the Harvester persistence startup error.',
    ).toContain('HARVESTER_ORDER_HISTORY_PERSISTENCE_FAILED');
    expect(
      message,
      'HTTP 503 must not suggest that no matching records were found.',
    ).not.toContain('No persisted');
  });
});
