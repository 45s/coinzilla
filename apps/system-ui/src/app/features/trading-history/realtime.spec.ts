import { describe, expect, it } from 'vitest';

import {
  parseTradingHistoryUpdatedEvent,
  planTradingHistoryRefresh,
  tradingHistoryReconnectDelayMs,
  tradingHistoryReconnectStatus,
  TRADING_HISTORY_METADATA_REFRESH_DELAY_MS,
} from './realtime';

describe('Trading History event parser', () => {
  it('extracts resource invalidations from supported update events', () => {
    expect(parseTradingHistoryUpdatedEvent({
      serializedMessage: '{"type":"trading-history.updated","resources":["orders","fills"]}',
    }), 'Supported events must expose their affected resource names.').toEqual({
      kind: 'updated',
      resources: ['orders', 'fills'],
    });
  });

  it('keeps metadata refreshes valid when resources are omitted', () => {
    expect(parseTradingHistoryUpdatedEvent({
      serializedMessage: '{"type":"trading-history.updated"}',
    }), 'A valid update without resource names must still trigger metadata refresh.').toEqual({ kind: 'updated', resources: [] });
  });

  it('distinguishes unrelated events from malformed transport messages', () => {
    expect(parseTradingHistoryUpdatedEvent({
      serializedMessage: '{"type":"other"}',
    }), 'A valid event for another feature must be ignored without closing the stream.').toEqual({ kind: 'ignored' });
    for (const serializedMessage of ['not-json', 'null', '[]']) {
      expect(parseTradingHistoryUpdatedEvent({ serializedMessage }), 'Malformed transport messages must be identified for connection recovery.').toEqual({ kind: 'invalid' });
    }
  });
});

describe('Trading History realtime policies', () => {
  it('uses bounded retry delays and marks the final retry as offline', () => {
    expect(tradingHistoryReconnectDelayMs(0)).toBe(1_000);
    expect(tradingHistoryReconnectDelayMs(5)).toBe(30_000);
    expect(tradingHistoryReconnectDelayMs(100)).toBe(30_000);
    expect(tradingHistoryReconnectDelayMs(-1)).toBe(1_000);
    expect(tradingHistoryReconnectDelayMs(Number.NaN)).toBe(1_000);
    expect(tradingHistoryReconnectStatus(4)).toBe('reconnecting');
    expect(tradingHistoryReconnectStatus(5)).toBe('offline');
  });

  it('defines the metadata debounce interval outside the presentation component', () => {
    expect(TRADING_HISTORY_METADATA_REFRESH_DELAY_MS).toBe(250);
  });

  it('refreshes metadata for every update and records only for the active resource', () => {
    const update = parseTradingHistoryUpdatedEvent({
      serializedMessage: '{"type":"trading-history.updated","resources":["orders","fills"]}',
    });
    expect(planTradingHistoryRefresh({
      event: update,
      currentResource: 'orders',
    })).toEqual({
      refreshMetadata: true,
      refreshRecords: true,
    });
    expect(planTradingHistoryRefresh({
      event: update,
      currentResource: 'commissions',
    })).toEqual({
      refreshMetadata: true,
      refreshRecords: false,
    });
    expect(planTradingHistoryRefresh({
      event: { kind: 'ignored' },
      currentResource: 'orders',
    })).toEqual({
      refreshMetadata: false,
      refreshRecords: false,
    });
  });
});
