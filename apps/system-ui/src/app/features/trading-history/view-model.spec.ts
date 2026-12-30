import { describe, expect, it } from 'vitest';

import type { TradingHistoryRecord, TradingHistoryResource } from './contracts';
import {
  createTradingHistoryDetailEntries,
  createTradingHistoryFilters,
  formatTradingHistoryAmount,
  formatTradingHistoryAmountLabel,
  formatTradingHistoryAsset,
  formatTradingHistoryOrderReference,
  formatTradingHistoryQuoteAmount,
  formatTradingHistoryTradeReference,
  formatTradingHistoryPrice,
  formatTradingHistoryPriceLabel,
  formatTradingHistoryReference,
  formatTradingHistoryStatus,
  formatTradingHistoryStatusLabel,
  formatTradingHistoryTimestamp,
} from './view-model';

function record(value: Record<string, unknown>): TradingHistoryRecord {
  return value as unknown as TradingHistoryRecord;
}

describe('trading history view model', () => {
  it('maps resource-specific labels and API filter field names', () => {
    const resources: readonly TradingHistoryResource[] = ['orders', 'fills', 'commissions'];
    expect(resources.map((resource) => formatTradingHistoryAmountLabel({ resource })), 'Each resource must identify the amount represented in its table.').toEqual(['Executed / original', 'Base quantity', 'Fee amount']);
    expect(resources.map((resource) => formatTradingHistoryPriceLabel({ resource })), 'Each resource must have its correct price-column label.').toEqual([
      'Limit price',
      'Execution price',
      'Quote valuation',
    ]);
    expect(resources.map((resource) => formatTradingHistoryStatusLabel({ resource })), 'Each resource must have its correct status-column label.').toEqual([
      'Order status',
      'Commission status',
      'Asset',
    ]);
    expect(createTradingHistoryFilters({
      resource: 'orders',
      symbol: ' BTCUSDT ',
      side: 'BUY',
      status: ' FILLED ',
      asset: 'BNB',
    }), 'Order filters must trim values and use the order status contract.').toEqual({
      symbol: 'BTCUSDT',
      side: 'BUY',
      status: 'FILLED',
    });
    expect(createTradingHistoryFilters({
      resource: 'fills',
      symbol: '',
      side: '',
      status: ' PAID ',
      asset: 'BNB',
    }), 'Fill status filters must map to commissionStatus and ignore commission-only asset filters.').toEqual({
      commissionStatus: 'PAID',
    });
    expect(createTradingHistoryFilters({
      resource: 'commissions',
      symbol: '',
      side: '',
      status: 'IGNORED',
      asset: ' BNB ',
    }), 'Commission asset filters must map to assetCode.').toEqual({ assetCode: 'BNB' });
  });

  it('formats order and fill identifiers, amounts, prices, status and timestamps', () => {
    const order = record({
      id: 'order-12345678901234567890',
      exchangeOrderId: 'exchange-1',
      clientOrderId: 'client-1',
      status: 'FILLED',
      executedQuantity: '0.5',
      originalQuantity: '0.75',
      limitPrice: '250.00',
      exchangeCreatedAt: null,
      localFirstObservedAt: '2026-11-29T10:00:00.000Z',
    });
    expect(formatTradingHistoryReference({ record: order }), 'Exchange order IDs must take precedence over local record IDs.').toBe('Order exchange-1');
    expect(formatTradingHistoryAmount({ record: order }), 'Order amounts must show executed and original quantities.').toBe('0.5 / 0.75');
    expect(formatTradingHistoryPrice({ record: order }), 'Order prices must use the limit price.').toBe('250.00');
    expect(formatTradingHistoryStatus({ record: order }), 'Order status must use the persisted status field.').toBe('FILLED');
    expect(formatTradingHistoryTimestamp({ record: order }), 'Order timestamps must fall back to the first local observation.').toBe('2026-11-29T10:00:00.000Z');

    const fill = record({
      id: 'fill-1',
      exchangeTradeId: 'trade-1',
      executedBaseQuantity: '0.12500000',
      executionPrice: '65000.00000000',
      commissionStatus: 'PAID',
      exchangeExecutedAt: '2026-11-29T10:01:00.000Z',
      localObservedAt: '2026-11-29T10:02:00.000Z',
    });
    expect(formatTradingHistoryReference({ record: fill }), 'Exchange trade IDs must take precedence for fills.').toBe('Trade trade-1');
    expect(formatTradingHistoryAmount({ record: fill }), 'Fill quantity must preserve the source decimal string.').toBe('0.12500000');
    expect(formatTradingHistoryQuoteAmount({ record: record({ ...fill, executedQuoteQuantity: '8.12500000' }) }), 'Fill quote quantity must preserve the exact persisted decimal string.').toBe('8.12500000');
    expect(formatTradingHistoryTradeReference({ record: fill }), 'The exchange trade ID must be independently visible.').toBe('Trade ID trade-1');
    expect(formatTradingHistoryOrderReference({ record: record({ ...fill, exchangeOrderId: 'order-1' }) }), 'The exchange order ID must be independently visible.').toBe('Order ID order-1');
    expect(formatTradingHistoryPrice({ record: fill }), 'Fill price must preserve the source decimal string.').toBe('65000.00000000');
    expect(formatTradingHistoryStatus({ record: fill }), 'Fill status must use the commission status field.').toBe('PAID');
    expect(formatTradingHistoryTimestamp({ record: fill }), 'Fill timestamps must use the exchange execution time when available.').toBe('2026-11-29T10:01:00.000Z');
  });

  it('formats commission assets and quote valuation and safely handles missing values', () => {
    const commission = record({
      id: 10,
      amount: '0.001',
      assetCode: 'BNB',
      quoteValueAmount: '0.50',
      exchangeExecutedAt: null,
      localObservedAt: null,
    });
    expect(formatTradingHistoryAsset({ record: commission }), 'Commission rows must show the fee asset.').toBe('BNB');
    expect(formatTradingHistoryAmount({ record: commission }), 'Commission amount must retain its exact decimal string.').toBe('0.001');
    expect(formatTradingHistoryPrice({ record: commission }), 'Commission quote valuation must be used when no execution or limit price exists.').toBe('0.50');
    expect(formatTradingHistoryTimestamp({ record: commission }), 'Missing commission timestamps must be explicitly unavailable.').toBe('Not recorded');
    expect(formatTradingHistoryAsset({ record: record({ id: 'order', symbol: 'BTCUSDT' }) }), 'Non-commission records must not invent an asset code.').toBe('Not recorded');
  });

  it('creates detail entries without internal IDs or nested evidence collections', () => {
    expect(createTradingHistoryDetailEntries({
      record: record({
        id: 'record-1',
        symbol: 'BTCUSDT',
        clientOrderId: 'client-1',
        amount: '0.1',
        commissions: [{ amount: '0.01' }],
        metadata: { source: 'exchange' },
        missing: null,
      }),
    }), 'Detail projection must include scalar evidence, humanize keys and omit internal/nested fields.').toEqual([
      { label: 'Symbol', value: 'BTCUSDT' },
      { label: 'Client Order Id', value: 'client-1' },
      { label: 'Amount', value: '0.1' },
      { label: 'Missing', value: 'Not recorded' },
    ]);
    expect(createTradingHistoryDetailEntries({ record: null }), 'No selected record must produce no detail entries.').toEqual([]);
    expect(formatTradingHistoryReference({ record: record({ id: '123456789012345678901234' }) }), 'Long local IDs must be shortened for display.').toBe('Record 1234567890…901234');
  });
});
