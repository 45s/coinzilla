import { describe, expect, it } from 'vitest';

import { describeTradingHistoryRequestError } from './describe-error';

describe('describeTradingHistoryRequestError', () => {
  it('explains that the local Harvester API is unreachable for network failures', () => {
    expect(describeTradingHistoryRequestError({ status: 0 })).toContain('Harvester API is unavailable');
  });

  it('includes the HTTP status for server and client responses', () => {
    expect(describeTradingHistoryRequestError({ status: 503 })).toBe(
      'Harvester request failed (HTTP 503). Retry the request or check the API logs.',
    );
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
