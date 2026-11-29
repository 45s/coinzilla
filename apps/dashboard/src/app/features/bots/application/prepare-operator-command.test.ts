import { describe, expect, it } from 'vitest';

import { prepareOperatorCommand } from './prepare-operator-command';

const enabledMarkets = [
  { symbol: 'BTCUSDT', enabled: true },
  { symbol: 'ADAUSDT', enabled: false },
];

describe('prepareOperatorCommand', () => {
  it('normalizes and prepares a market command only for an enabled configured market', () => {
    expect(prepareOperatorCommand({
      command: 'pause',
      selectedSymbol: ' btcusdt ',
      markets: enabledMarkets,
    }), 'A configured enabled market command must be normalized and represented as a pending confirmation.').toEqual({
      ok: true,
      command: 'pause',
      symbol: 'BTCUSDT',
      label: 'Pause BUYs for BTCUSDT',
    });
  });

  it('rejects market commands without a selected symbol', () => {
    expect(prepareOperatorCommand({
      command: 'pause',
      selectedSymbol: '  ',
      markets: enabledMarkets,
    }), 'A market-specific BUY command must require a selected symbol.').toEqual({
      ok: false,
      reason: 'symbol-required',
      message: 'Choose a configured market before requesting Pause or Unpause.',
    });
  });

  it('rejects market commands for disabled or unknown markets', () => {
    for (const symbol of ['ADAUSDT', 'DOGEUSDT']) {
      expect(prepareOperatorCommand({
        command: 'unpause',
        selectedSymbol: symbol,
        markets: enabledMarkets,
      }), `Market command must reject disabled or unknown market ${symbol}.`).toMatchObject({
        ok: false,
        reason: 'market-not-enabled',
      });
    }
  });

  it('prepares global BUY commands without requiring a market symbol', () => {
    expect(prepareOperatorCommand({
      command: 'pauseallbuys',
      markets: enabledMarkets,
    }), 'A global pause command must not require a market selection.').toEqual({
      ok: true,
      command: 'pauseallbuys',
      label: 'Pause BUYs across all markets',
    });
    expect(prepareOperatorCommand({
      command: 'resumeallbuys',
      selectedSymbol: 'BTCUSDT',
      markets: enabledMarkets,
    }), 'A global resume command must not require a market selection.').toEqual({
      ok: true,
      command: 'resumeallbuys',
      label: 'Resume BUYs across all markets',
    });
  });
});
