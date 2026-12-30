import { describe, expect, it } from 'vitest';

import type { ExchangeAccountData } from './contracts';
import {
  filterExchangeAccounts,
  readExchangeBalances,
  readExchangeOpenOrders,
} from './view-model';

const accounts: readonly ExchangeAccountData[] = [
  {
    providerInstanceId: 'binance-live',
    providerType: 'binance',
    accountId: 'primary',
    environment: 'live',
    connected: true,
    accountSnapshot: {
      sourceTime: '2026-11-29T12:00:00.000Z',
      balances: [
        { asset: { code: 'BTC' }, free: { amount: '0.12500000' }, locked: '0.01', total: '0.13500000' },
        { asset: { code: 'USDT' }, free: '500.00', locked: '0', total: '500.00' },
        {},
      ],
    },
    openOrders: [
      { symbol: 'BTCUSDT', side: 'BUY', type: 'LIMIT', price: { amount: '65000.00' }, quantity: '0.01', executedQuantity: '0.002', remainingQuantity: '0.008', status: 'NEW' },
    ],
    errors: {},
  },
  {
    providerInstanceId: 'bitunix-test',
    providerType: 'bitunix',
    accountId: 'secondary',
    environment: 'testnet',
    connected: false,
    accountSnapshot: null,
    openOrders: null,
    errors: {},
  },
];

describe('exchange account view model', () => {
  it('filters and sorts accounts using the selected connection, environment, query and favorites', () => {
    expect(filterExchangeAccounts({
      accounts,
      searchQuery: 'secondary',
      connectionFilter: 'all',
      environmentFilter: 'testnet',
      favoritesOnly: false,
      favorites: new Set(['binance-live']),
    }), 'Account filtering must combine the selected constraints.').toEqual([accounts[1]]);
    expect(filterExchangeAccounts({
      accounts,
      searchQuery: '',
      connectionFilter: 'all',
      environmentFilter: 'all',
      favoritesOnly: false,
      favorites: new Set(['bitunix-test']),
    }).map((account) => account.providerInstanceId), 'Favorite accounts must sort ahead of non-favorites.').toEqual(['bitunix-test', 'binance-live']);
  });

  it('maps exchange balances without losing decimal strings and ignores empty rows', () => {
    expect(readExchangeBalances(accounts[0]!), 'Balance rows must preserve provider decimal strings and discard empty records.').toEqual([
      { code: 'BTC', free: '0.12500000', locked: '0.01', total: '0.13500000' },
      { code: 'USDT', free: '500.00', locked: '0', total: '500.00' },
    ]);
    expect(readExchangeBalances(accounts[1]!), 'An unavailable account snapshot must produce no balances.').toEqual([]);
  });

  it('maps open orders with provider aliases and explicit unavailable values', () => {
    expect(readExchangeOpenOrders(accounts[0]!), 'Open-order mapping must preserve decimal strings and provider fields.').toEqual([
      {
        symbol: 'BTCUSDT',
        side: 'BUY',
        type: 'LIMIT',
        price: '65000.00',
        quantity: '0.01',
        executed: '0.002',
        remaining: '0.008',
        status: 'NEW',
      },
    ]);
    expect(readExchangeOpenOrders(accounts[1]!), 'A missing open-order snapshot must remain an empty list.').toEqual([]);
  });
});
