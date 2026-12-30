import { describe, expect, it, vi } from 'vitest';

import { createBinancePositionLoader } from './load-binance-positions';

function createPositions(providerInstanceId: string) {
  return {
    status: 'available' as const,
    source: 'BINANCE_SPOT_EXECUTIONS' as const,
    providerInstanceId,
    accountId: 'primary',
    environment: 'testnet' as const,
    historyStartTime: 0,
    marketsQueried: ['BTCUSDT'],
    marketHistoryPagesComplete: true,
    marketUniverseComplete: false as const,
    complete: false as const,
    observedAt: '2026-12-14T12:00:00.000Z',
    errorCode: null,
    positions: [],
  };
}

describe('createBinancePositionLoader', () => {
  it('loads all active accounts independently and keys results by provider instance', async () => {
    const gateway = {
      getBinancePositions: vi.fn(async (providerInstanceId: string) => createPositions(providerInstanceId)),
    };
    const load = createBinancePositionLoader({ gateway });

    const result = await load([
      { providerInstanceId: 'binance-testnet' },
      { providerInstanceId: 'binance-live' },
    ], { forceRefresh: true });

    expect(gateway.getBinancePositions).toHaveBeenCalledTimes(2);
    expect(gateway.getBinancePositions).toHaveBeenCalledWith('binance-testnet', { forceRefresh: true });
    expect(result['binance-testnet']?.data?.providerInstanceId).toBe('binance-testnet');
    expect(result['binance-live']?.data?.providerInstanceId).toBe('binance-live');
    expect(result['binance-live']?.error).toBeNull();
  });

  it('preserves one account failure without hiding successful accounts', async () => {
    const gateway = {
      getBinancePositions: vi.fn(async (providerInstanceId: string) => {
        if (providerInstanceId === 'binance-live') {
          throw new Error('exchange unavailable');
        }
        return createPositions(providerInstanceId);
      }),
    };
    const load = createBinancePositionLoader({ gateway });

    const result = await load([
      { providerInstanceId: 'binance-testnet' },
      { providerInstanceId: 'binance-live' },
    ]);

    expect(result['binance-testnet']?.data?.status).toBe('available');
    expect(result['binance-live']?.data).toBeNull();
    expect(result['binance-live']?.error).toContain('could not retrieve');
  });

  it('rejects a missing application gateway', () => {
    expect(() => createBinancePositionLoader({ gateway: {} as never })).toThrow(/positions gateway/);
  });
});
