import { describe, expect, it } from 'vitest';

import { describeTradingHistoryRequestError } from './describe-error';

describe('describeTradingHistoryRequestError', () => {
  it('explains that the local Harvester API is unreachable for network failures', () => {
    expect(describeTradingHistoryRequestError({ status: 0 })).toContain('Harvester API is unreachable');
  });

  it('explains the persisted-history dependency when Harvester returns HTTP 503', () => {
    const message = describeTradingHistoryRequestError({ status: 503 });
    expect(message, 'HTTP 503 must identify unavailable persisted-history storage.').toContain('Persisted trading-history storage is unavailable');
    expect(message, 'HTTP 503 must identify the affected read-only resources.').toContain('Orders, Fills or Commissions');
    expect(message, 'HTTP 503 must direct operators to the Harvester startup diagnostic.').toContain('HARVESTER_ORDER_HISTORY_PERSISTENCE_FAILED');
    expect(message, 'HTTP 503 must not be described as a successful empty result.').not.toContain('No persisted');
  });

  it('includes the HTTP status for other server and client responses', () => {
    expect(describeTradingHistoryRequestError({ status: 500 })).toContain('(HTTP 500)');
    expect(describeTradingHistoryRequestError({ status: 404 })).toContain('(HTTP 404)');
  });

  it('uses a stable fallback for non-HTTP and unknown failures', () => {
    expect(describeTradingHistoryRequestError(new Error('internal detail'))).toBe(
      'Harvester request failed. Retry the request or check the API logs.',
    );
    expect(describeTradingHistoryRequestError(null)).toBe(
      'Harvester request failed. Retry the request or check the API logs.',
    );
  });
});
