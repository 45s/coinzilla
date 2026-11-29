import { describe, expect, it } from 'vitest';

import type { ExchangeAccountData } from '../exchanges/contracts';
import { buildOpenOrdersViewModel, createOrderDetailsJson } from './view-model';

const accounts: readonly ExchangeAccountData[] = [
  {
    providerInstanceId: 'binance-live',
    providerType: 'binance',
    accountId: 'primary',
    environment: 'live',
    connected: true,
    accountSnapshot: null,
    openOrders: [
      { exchangeOrderId: '1001', symbol: 'BTCUSDT', side: 'BUY', type: 'LIMIT', price: '65000', quantity: '0.01', executedQuantity: '0.002', remainingQuantity: '0.008', status: 'NEW' },
      { exchangeOrderId: '1002', symbol: 'ETHUSDT', side: 'SELL', type: 'MARKET', price: '3000', quantity: '0.5', executedQuantity: '0.5', remainingQuantity: '0', status: 'FILLED' },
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
    errors: { openOrders: 'Unavailable' },
  },
];

describe('open orders view model', () => {
  it('builds account groups, counts, filter options and visible orders', () => {
    const viewModel = buildOpenOrdersViewModel({
      accounts,
      searchQuery: 'BTC',
      providerFilter: 'all',
      sideFilter: 'all',
      statusFilter: 'all',
    });
    expect(viewModel.totalOpenOrders, 'The total count must reflect all source open orders.').toBe(2);
    expect(viewModel.statusOptions, 'Status options must be unique and sorted from available orders.').toEqual(['FILLED', 'NEW']);
    expect(viewModel.providerOptions, 'Provider options must retain account identity and environment.').toEqual([
      { value: 'binance-live', label: 'binance · primary · LIVE' },
      { value: 'bitunix-test', label: 'bitunix · secondary · TESTNET' },
    ]);
    expect(viewModel.visibleOrderCount, 'The visible count must reflect the active search filter.').toBe(1);
    expect(viewModel.orderGroups.map((group) => group.orders.map((order) => order.symbol)), 'Only matching orders must remain visible while unavailable account groups remain reportable.').toEqual([['BTCUSDT'], []]);
  });

  it('applies provider, side and status filters consistently', () => {
    const viewModel = buildOpenOrdersViewModel({
      accounts,
      searchQuery: '',
      providerFilter: 'binance-live',
      sideFilter: 'SELL',
      statusFilter: 'FILLED',
    });
    expect(viewModel.visibleOrderCount, 'Provider, side and status filters must be applied together.').toBe(1);
    expect(viewModel.orderGroups[0]?.orders[0]?.symbol, 'The filtered group must contain the matching sell order.').toBe('ETHUSDT');
  });

  it('creates a provider-qualified details document for a selected order', () => {
    const viewModel = buildOpenOrdersViewModel({
      accounts,
      searchQuery: 'BTC',
      providerFilter: 'all',
      sideFilter: 'all',
      statusFilter: 'all',
    });
    const selected = viewModel.orderGroups[0]?.orders[0] ?? null;
    expect(JSON.parse(createOrderDetailsJson({ selectedOrder: selected })), 'Order evidence must include both account provenance and the original provider payload.').toEqual({
      provider: {
        providerType: 'binance',
        providerInstanceId: 'binance-live',
        accountId: 'primary',
        environment: 'live',
      },
      order: accounts[0]?.openOrders?.[0],
    });
    expect(createOrderDetailsJson({ selectedOrder: null }), 'No selected order must produce an empty details document.').toBe('');
  });
});
