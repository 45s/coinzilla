import { describe, expect, it } from 'vitest';

import { describeMarketScreenerRequestError } from './describe-error';

describe('describeMarketScreenerRequestError', () => {
  it('explains local API connectivity failures', () => {
    expect(describeMarketScreenerRequestError({ status: 0 })).toBe(
      'Cannot reach local Harvester at 127.0.0.1:4201.',
    );
  });

  it('includes the HTTP status for unsuccessful market requests', () => {
    expect(describeMarketScreenerRequestError({ status: 502 })).toBe('Market data request failed (502).');
  });

  it('preserves non-HTTP Error messages and uses a stable fallback for unknown values', () => {
    expect(describeMarketScreenerRequestError(new Error('Transport failed.'))).toBe('Transport failed.');
    expect(describeMarketScreenerRequestError(undefined)).toBe('Market data request failed.');
  });
});
