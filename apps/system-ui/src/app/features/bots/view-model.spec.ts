import { describe, expect, it } from 'vitest';

import {
  formatBotsRuntimeDuration,
  isCompleteBotsRuntimeStatusPayload,
  groupBotsMarkets,
  readBotsMarketRows,
  readBotsPortfolioPositions,
  readBotsRuntimeStatus,
} from './view-model';

describe('Bots view model', () => {
  it('classifies enabled ready, enabled blocked and disabled markets in the shared view model', () => {
    const markets = [
      { symbol: 'BTCUSDT', enabled: true, readiness: 'READY' },
      { symbol: 'ETHUSDT', enabled: true, readiness: 'BLOCKED' },
      { symbol: 'ADAUSDT', enabled: false, readiness: 'READY' },
    ] as const;

    expect(groupBotsMarkets(markets), 'Market classification must distinguish enabled-ready, enabled-blocked and disabled markets.').toEqual({
      active: [markets[0]],
      blocked: [markets[1]],
      disabled: [markets[2]],
    });
  });

  it('validates complete runtime snapshots without Angular or browser dependencies', () => {
    const completeStatus = {
      observedAt: 120000,
      runtimeState: 'RUNNING',
      tradingEnabled: true,
      readiness: { state: 'READY', blockers: [] },
      userData: { ready: true },
      markets: { configured: 3, enabled: 2, blocked: 1 },
    };

    expect(isCompleteBotsRuntimeStatusPayload(completeStatus), 'A complete authoritative runtime status must pass the shared framework-independent contract.').toBe(true);
    expect(isCompleteBotsRuntimeStatusPayload({ ...completeStatus, markets: { configured: 3, enabled: 2, blocked: '1' } }), 'A non-integer market count must invalidate the complete runtime status.').toBe(false);
    expect(isCompleteBotsRuntimeStatusPayload({ ...completeStatus, readiness: { state: 'READY', blockers: 'none' } }), 'Readiness blockers must remain an array in a complete runtime status.').toBe(false);
    expect(isCompleteBotsRuntimeStatusPayload(null), 'Null must not be accepted as a runtime status payload.').toBe(false);
    expect(isCompleteBotsRuntimeStatusPayload({ ...completeStatus, observedAt: -1 }), 'A negative observation timestamp must not be accepted as fresh runtime evidence.').toBe(false);
    expect(isCompleteBotsRuntimeStatusPayload({ ...completeStatus, markets: { configured: -1, enabled: 2, blocked: 1 } }), 'Configured market counts must be non-negative.').toBe(false);
    expect(isCompleteBotsRuntimeStatusPayload({ ...completeStatus, markets: { configured: 3, enabled: -1, blocked: 1 } }), 'Enabled market counts must be non-negative.').toBe(false);
    expect(isCompleteBotsRuntimeStatusPayload({ ...completeStatus, markets: { configured: 3, enabled: 2, blocked: -1 } }), 'Blocked market counts must be non-negative.').toBe(false);
  });

  it('maps the effective runtime strategy, readiness and lifecycle timestamps', () => {
    const status = readBotsRuntimeStatus({
      observedAt: 120000,
      startedAt: 60000,
      runtimeState: 'RUNNING',
      broker: 'binance',
      tradingEnabled: true,
      tradingMode: 'testnet',
      strategyMode: 'conservative-testnet',
      stopping: false,
      readiness: { state: 'BLOCKED', blockers: ['USER_DATA_NOT_READY', 7] },
      userData: { ready: false, status: 'STALE', ageMs: 1500 },
      markets: { configured: 3, enabled: 2, blocked: 1 },
    });

    expect(status, 'Runtime status mapping must preserve the authoritative fields and normalized readiness details.').toMatchObject({
      observedAt: 120000,
      startedAt: 60000,
      runtimeState: 'RUNNING',
      broker: 'binance',
      tradingEnabled: true,
      tradingMode: 'testnet',
      strategyMode: 'conservative-testnet',
      readiness: { state: 'BLOCKED', blockers: ['USER_DATA_NOT_READY'] },
      userData: { ready: false, status: 'STALE', ageMs: 1500 },
      marketCounts: { configured: 3, enabled: 2, blocked: 1 },
    });
  });

  it('returns null for non-object runtime payloads and safe defaults for incomplete snapshots', () => {
    expect(readBotsRuntimeStatus(null), 'Null runtime payloads must not produce a status view model.').toBeNull();
    expect(readBotsRuntimeStatus([]), 'Array runtime payloads must not produce a status view model.').toBeNull();

    const status = readBotsRuntimeStatus({
      observedAt: -1,
      startedAt: 'unknown',
      runtimeState: null,
      broker: '',
      tradingEnabled: false,
      tradingMode: null,
      strategyMode: '',
      readiness: null,
      userData: null,
      markets: null,
    });

    expect(status, 'Incomplete snapshots must normalize to safe display defaults without treating invalid timestamps as fresh.').toMatchObject({
      observedAt: null,
      startedAt: null,
      runtimeState: 'UNKNOWN',
      broker: 'Unknown broker',
      tradingEnabled: false,
      tradingMode: 'Unknown environment',
      strategyMode: 'Not reported',
      readiness: { state: 'UNKNOWN', blockers: [] },
      userData: { ready: false, status: 'UNKNOWN', ageMs: null },
      marketCounts: { configured: 0, enabled: 0, blocked: 0 },
    });
  });

  it('normalizes invalid and negative runtime market counts to zero', () => {
    const status = readBotsRuntimeStatus({
      observedAt: 1,
      markets: { configured: -1, enabled: 1.5, blocked: 0 },
    });

    expect(status?.marketCounts, 'Negative or fractional market counts must not be exposed as runtime totals.').toEqual({
      configured: 0,
      enabled: 0,
      blocked: 0,
    });
  });

  it('maps valid, blocked and disabled market snapshots without accepting malformed rows', () => {
    const markets = readBotsMarketRows({
      markets: [
        { symbol: 'BTCUSDT', enabled: true, readiness: 'READY', operatorBuysPaused: true, blockers: [], latestPrice: '65000.00000000', priceFresh: true },
        { symbol: 'ADAUSDT', enabled: true, blockers: ['USER_DATA_NOT_READY', 1], latestPrice: 0, priceFresh: false },
        { symbol: 'SOLUSDT', enabled: false, blockers: [] },
        { symbol: 7, enabled: true },
        null,
      ],
    });

    expect(markets, 'Only valid market rows must be retained.').toHaveLength(3);
    expect(markets[0], 'The enabled-ready market must preserve its status, pause and price fields.').toMatchObject({
      symbol: 'BTCUSDT',
      enabled: true,
      readiness: 'READY',
      operatorBuysPaused: true,
      latestPrice: '65000.00000000',
      priceFresh: true,
    });
    expect(markets[1], 'Malformed optional market fields must normalize without losing the valid symbol.').toMatchObject({
      symbol: 'ADAUSDT',
      readiness: 'UNKNOWN',
      blockers: ['USER_DATA_NOT_READY'],
      latestPrice: null,
      priceFresh: false,
    });
    expect(markets[2], 'Disabled markets must retain the disabled readiness projection.').toMatchObject({
      symbol: 'SOLUSDT',
      enabled: false,
      readiness: 'DISABLED',
    });
    expect(readBotsMarketRows({ markets: 'invalid' }), 'A malformed market collection must produce no rows.').toEqual([]);
  });

  it('preserves Portfolio decimal strings and keeps optional recovery fields nullable', () => {
    const positions = readBotsPortfolioPositions({
      positions: [
        {
          symbol: 'BTCUSDT',
          baseAsset: 'BTC',
          quoteAsset: 'USDT',
          activeQuantity: '0.12500000',
          freeQuantity: '0.00100000',
          totalQuantity: '0.12600000',
          investedQuote: '500.00000000',
          quoteNetCashFlow: '-500.00000000',
          recovery: {
            buyCost: '500.00000000',
            netSellProceeds: '0',
            outstandingRecoveryAmount: '500.00000000',
            realizedNetProfit: '0',
          },
        },
        { symbol: 'ADAUSDT', recovery: null },
        { symbol: 5 },
        null,
      ],
    });

    expect(positions, 'Only portfolio positions with a valid symbol must be retained.').toHaveLength(2);
    expect(positions[0], 'Portfolio decimal strings and recovery accounting fields must be preserved exactly.').toMatchObject({
      symbol: 'BTCUSDT',
      activeQuantity: '0.12500000',
      freeQuantity: '0.00100000',
      totalQuantity: '0.12600000',
      investedQuote: '500.00000000',
      quoteNetCashFlow: '-500.00000000',
      recovery: {
        buyCost: '500.00000000',
        netSellProceeds: '0',
        outstandingRecoveryAmount: '500.00000000',
        realizedNetProfit: '0',
      },
    });
    expect(positions[1], 'Missing optional position and recovery values must remain null.').toMatchObject({
      symbol: 'ADAUSDT',
      baseAsset: null,
      quoteAsset: null,
      activeQuantity: null,
      recovery: null,
    });
    expect(readBotsPortfolioPositions({ positions: null }), 'A malformed portfolio collection must produce no positions.').toEqual([]);
  });

  it('formats elapsed process time across seconds, hours and days', () => {
    const status = readBotsRuntimeStatus({
      observedAt: 120000,
      startedAt: 60000,
      runtimeState: 'RUNNING',
      tradingEnabled: true,
    });
    expect(formatBotsRuntimeDuration(status), 'Runtime duration must format elapsed seconds and minutes.').toBe('1m 0s');

    expect(formatBotsRuntimeDuration({
      ...status!,
      startedAt: 0,
      observedAt: 3660000,
    }), 'Runtime duration must format elapsed hours and minutes.').toBe('1h 1m');
    expect(formatBotsRuntimeDuration({
      ...status!,
      startedAt: 0,
      observedAt: 93780000,
    }), 'Runtime duration must format elapsed days, hours and minutes.').toBe('1d 2h 3m');
    expect(formatBotsRuntimeDuration(null), 'A missing runtime status must not report an elapsed duration.').toBe('Not reported');
    expect(formatBotsRuntimeDuration({
      ...status!,
      startedAt: null,
    }), 'A missing process start time must not report an elapsed duration.').toBe('Not reported');
    expect(formatBotsRuntimeDuration({
      ...status!,
      startedAt: 2000,
      observedAt: 1000,
    }), 'An observation before the process start must not report a negative duration.').toBe('Not reported');
  });
});
