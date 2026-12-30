import { describe, expect, it } from 'vitest';

import { readOperatorMarkets } from './view-model';

describe('readOperatorMarkets', () => {
  it('maps only valid market records and normalizes optional status fields', () => {
    expect(readOperatorMarkets({
      markets: [
        { symbol: 'BTCUSDT', enabled: true, operatorBuysPaused: true, readiness: 'READY', blockers: ['USER_DATA_NOT_READY', 1] },
        { symbol: 'ADAUSDT', enabled: false, blockers: null },
        { symbol: 5, enabled: true },
        null,
      ],
    }), 'The operator view model must retain valid markets and ignore malformed rows.').toEqual([
      { symbol: 'BTCUSDT', enabled: true, operatorBuysPaused: true, readiness: 'READY', blockers: ['USER_DATA_NOT_READY'] },
      { symbol: 'ADAUSDT', enabled: false, operatorBuysPaused: false, readiness: 'UNKNOWN', blockers: [] },
    ]);
  });

  it('returns an empty list for unavailable or malformed market resources', () => {
    expect(readOperatorMarkets(null), 'A missing market resource must not produce fabricated rows.').toEqual([]);
    expect(readOperatorMarkets({ markets: 'invalid' }), 'A malformed market collection must remain empty.').toEqual([]);
  });
});
