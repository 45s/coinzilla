import { describe, expect, it } from 'vitest';

import { createOperatorCommandRequest, prepareOperatorCommand } from './prepare-operator-command';

const configuredMarkets = [
  { symbol: 'BTCUSDT', enabled: true },
  { symbol: 'ADAUSDT', enabled: false },
];

describe('prepareOperatorCommand', () => {
  it('creates a transport-independent request with only the selected market context', () => {
    expect(createOperatorCommandRequest({
      command: 'pause',
      symbol: 'BTCUSDT',
      requestId: 'request-1',
    }), 'A market command request must preserve its normalized symbol and caller-supplied request identity.').toEqual({
      command: 'pause',
      symbol: 'BTCUSDT',
      requestId: 'request-1',
    });
    expect(createOperatorCommandRequest({
      command: 'pauseallbuys',
      requestId: 'request-2',
    }), 'A global command request must not include a market symbol.').toEqual({
      command: 'pauseallbuys',
      requestId: 'request-2',
    });
  });

  it('normalizes a selected symbol for an enabled market command', () => {
    expect(prepareOperatorCommand({
      command: 'pause',
      selectedSymbol: ' btcusdt ',
      markets: configuredMarkets,
    }), 'A configured enabled market command must return its normalized symbol.').toEqual({
      ok: true,
      command: 'pause',
      symbol: 'BTCUSDT',
    });
  });

  it('rejects market commands without a selected symbol', () => {
    expect(prepareOperatorCommand({
      command: 'pause',
      selectedSymbol: '  ',
      markets: configuredMarkets,
    }), 'A market-specific BUY command must require a selected symbol.').toEqual({
      ok: false,
      reason: 'symbol-required',
      message: 'Choose a configured market before requesting Pause or Unpause.',
    });
  });

  it('rejects disabled and unknown markets', () => {
    for (const symbol of ['ADAUSDT', 'DOGEUSDT']) {
      expect(prepareOperatorCommand({
        command: 'unpause',
        selectedSymbol: symbol,
        markets: configuredMarkets,
      }), `Market command must reject disabled or unknown market ${symbol}.`).toMatchObject({
        ok: false,
        reason: 'market-not-enabled',
      });
    }
  });

  it('allows global BUY commands without a market selection', () => {
    expect(prepareOperatorCommand({
      command: 'pauseallbuys',
      markets: configuredMarkets,
    }), 'A global pause command must not require a market selection.').toEqual({
      ok: true,
      command: 'pauseallbuys',
    });
    expect(prepareOperatorCommand({
      command: 'resumeallbuys',
      selectedSymbol: 'BTCUSDT',
      markets: configuredMarkets,
    }), 'A global resume command must not require a market selection.').toEqual({
      ok: true,
      command: 'resumeallbuys',
    });
  });
});
