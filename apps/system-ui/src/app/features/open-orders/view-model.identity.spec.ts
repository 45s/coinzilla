import { describe, expect, it } from 'vitest'

import type { ExchangeAccountData } from '../exchanges/contracts'
import { buildOpenOrdersViewModel } from './view-model'

describe('Open Orders symbol-scoped row identity', () => {
  it('keeps equal broker order IDs from different symbols distinct', () => {
    const account: ExchangeAccountData = {
      providerInstanceId: 'binance-live',
      providerType: 'binance',
      accountId: 'primary',
      environment: 'live',
      connected: true,
      accountSnapshot: null,
      openOrders: [
        {
          exchangeOrderId: '101',
          symbol: 'BTCUSDT',
          side: 'BUY',
          type: 'LIMIT',
          price: '65000',
          quantity: '0.01',
          executedQuantity: '0',
          remainingQuantity: '0.01',
          status: 'NEW',
        },
        {
          exchangeOrderId: '101',
          symbol: 'ETHUSDT',
          side: 'BUY',
          type: 'LIMIT',
          price: '3000',
          quantity: '0.5',
          executedQuantity: '0',
          remainingQuantity: '0.5',
          status: 'NEW',
        },
      ],
      errors: {},
    }
    const viewModel = buildOpenOrdersViewModel({
      accounts: [account],
      searchQuery: '',
      providerFilter: 'all',
      sideFilter: 'all',
      statusFilter: 'all',
    })
    const keys = viewModel.orderGroups[0]?.orders.map(order => order.key) ?? []

    expect(keys).toHaveLength(2)
    expect(keys[0]).not.toBe(keys[1])
  })
})
