import { describe, expect, it } from 'vitest';

import type { ExchangeAccountData } from './contracts';
import { exchangeReconnectDelayMs, exchangeReconnectStatus, parseExchangeAccountsMessage } from './realtime';

const account: ExchangeAccountData = {
  providerInstanceId: 'binance-live',
  providerType: 'binance',
  accountId: 'primary',
  environment: 'live',
  connected: true,
  accountSnapshot: {
    sourceTime: '2026-11-29T12:00:00.000Z',
    balances: [],
  },
  openOrders: [],
  errors: {},
};

describe('exchange realtime protocol', () => {
  it('parses a complete authoritative account snapshot without changing decimal data', () => {
    const result = parseExchangeAccountsMessage(JSON.stringify({
      type: 'exchange-accounts.snapshot',
      observedAt: '2026-11-29T12:00:00.000Z',
      accounts: [account],
    }));

    expect(result).toEqual({
      kind: 'snapshot',
      observedAt: '2026-11-29T12:00:00.000Z',
      accounts: [account],
    });
  });

  it('distinguishes malformed JSON from an unrelated or malformed event', () => {
    expect(parseExchangeAccountsMessage('{broken')).toEqual({ kind: 'invalid-json' });
    expect(parseExchangeAccountsMessage(JSON.stringify({
      type: 'other.event',
      observedAt: '2026-11-29T12:00:00.000Z',
      accounts: [account],
    }))).toEqual({ kind: 'ignored' });
    expect(parseExchangeAccountsMessage(JSON.stringify({
      type: 'exchange-accounts.updated',
      observedAt: '2026-11-29T12:00:00.000Z',
      accounts: [{ ...account, environment: 'production' }],
    }))).toEqual({ kind: 'ignored' });
  });

  it('rejects malformed account collection envelopes instead of publishing partial snapshots', () => {
    expect(parseExchangeAccountsMessage(JSON.stringify({
      type: 'exchange-accounts.snapshot',
      observedAt: '2026-11-29T12:00:00.000Z',
      accounts: [account, null],
    }))).toEqual({ kind: 'ignored' });
  });

  it('uses a bounded reconnect schedule for invalid and out-of-range attempts', () => {
    expect(exchangeReconnectDelayMs(0)).toBe(1_000);
    expect(exchangeReconnectDelayMs(1)).toBe(2_000);
    expect(exchangeReconnectDelayMs(5)).toBe(30_000);
    expect(exchangeReconnectDelayMs(100)).toBe(30_000);
    expect(exchangeReconnectDelayMs(-1)).toBe(1_000);
    expect(exchangeReconnectDelayMs(Number.NaN)).toBe(1_000);
    expect(exchangeReconnectStatus(0)).toBe('reconnecting');
    expect(exchangeReconnectStatus(4)).toBe('reconnecting');
    expect(exchangeReconnectStatus(5)).toBe('offline');
    expect(exchangeReconnectStatus(100)).toBe('offline');
  });
});
