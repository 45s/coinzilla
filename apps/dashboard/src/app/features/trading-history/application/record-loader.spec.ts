import { describe, expect, it, vi } from 'vitest';

import type {
  CommissionRecord,
  FillDetail,
  FillRecord,
  OrderRecord,
  TradingHistoryPage,
  TradingHistoryRecord,
} from '../contracts';
import {
  createTradingHistoryRecordLoader,
  TRADING_HISTORY_PAGE_SIZE,
  loadTradingHistoryRecordDetail,
  type TradingHistoryRecordGateway,
  type TradingHistoryRecordQuery,
} from './record-loader';

function createPage<T extends TradingHistoryRecord>(id: string): TradingHistoryPage<T> {
  return {
    items: [{ id } as unknown as T],
    pagination: {
      limit: 25,
      offset: 0,
      total: 1,
      hasMore: false,
    },
  };
}

function createGateway(): TradingHistoryRecordGateway {
  return {
    listOrders: vi.fn().mockResolvedValue(createPage<OrderRecord>('order-1')),
    listFills: vi.fn().mockResolvedValue(createPage<FillRecord>('fill-1')),
    listCommissions: vi.fn().mockResolvedValue(createPage<CommissionRecord>('commission-1')),
    getOrder: vi.fn().mockResolvedValue({ id: 'order-detail' } as unknown as OrderRecord),
    getFill: vi.fn().mockResolvedValue({ id: 'fill-detail', commissions: [] } as unknown as FillDetail),
  };
}

function createLoader(input: {
  gateway?: TradingHistoryRecordGateway;
  query?: TradingHistoryRecordQuery;
  isConnected?: () => boolean;
} = {}) {
  const gateway = input.gateway ?? createGateway();
  const query = { ...input.query ?? {
    resource: 'orders' as const,
    filters: {},
    limit: 25,
    offset: 0,
  } };
  const setPage = vi.fn();
  const setLoading = vi.fn();
  const clearError = vi.fn();
  const onError = vi.fn();
  const loader = createTradingHistoryRecordLoader({
    gateway,
    getQuery: () => query,
    isConnected: input.isConnected ?? (() => true),
    setPage,
    setLoading,
    clearError,
    onError,
  });
  return { gateway, query, setPage, setLoading, clearError, onError, loader };
}

describe('Trading History pagination policy', () => {
  it('uses the shared page-size constant for API queries and page projections', () => {
    expect(TRADING_HISTORY_PAGE_SIZE).toBe(25);
  });
});

describe('createTradingHistoryRecordLoader', () => {
  it('routes each resource to its matching gateway operation', async () => {
    const orders = createLoader();
    await orders.loader.load();
    expect(orders.gateway.listOrders).toHaveBeenCalledOnce();

    const fills = createLoader({
      query: {
        resource: 'fills',
        filters: { symbol: 'BTCUSDT' },
        limit: 25,
        offset: 0,
      },
    });
    await fills.loader.load();
    expect(fills.gateway.listFills).toHaveBeenCalledWith(fills.query);

    const commissions = createLoader({
      query: {
        resource: 'commissions',
        filters: {},
        limit: 25,
        offset: 25,
      },
    });
    await commissions.loader.load();
    expect(commissions.gateway.listCommissions).toHaveBeenCalledWith(commissions.query);
  });

  it('does not query while disconnected', async () => {
    const result = createLoader({ isConnected: () => false });
    await result.loader.load();
    expect(result.gateway.listOrders).not.toHaveBeenCalled();
    expect(result.setLoading).not.toHaveBeenCalled();
  });

  it('coalesces concurrent requests and reloads the latest query after an in-flight change', async () => {
    let resolveFirst: ((page: TradingHistoryPage<OrderRecord>) => void) | undefined;
    const gateway = createGateway();
    vi.mocked(gateway.listOrders).mockImplementationOnce(() => new Promise((resolve) => {
      resolveFirst = resolve;
    }));
    const result = createLoader({ gateway });
    const first = result.loader.load();
    result.query.offset = 25;
    const second = result.loader.load();
    expect(second).toBe(first);
    resolveFirst?.(createPage<OrderRecord>('first'));
    await first;

    expect(gateway.listOrders).toHaveBeenCalledTimes(2);
    expect(result.setPage).toHaveBeenCalledTimes(2);
  });

  it('forces a second read for realtime updates even when the query key is unchanged', async () => {
    let resolveFirst: ((page: TradingHistoryPage<OrderRecord>) => void) | undefined;
    const gateway = createGateway();
    vi.mocked(gateway.listOrders).mockImplementationOnce(() => new Promise((resolve) => {
      resolveFirst = resolve;
    }));
    const result = createLoader({ gateway });
    const first = result.loader.load();
    result.loader.load({ force: true });
    resolveFirst?.(createPage<OrderRecord>('first'));
    await first;
    expect(gateway.listOrders).toHaveBeenCalledTimes(2);
  });

  it('keeps failures inside the loader boundary and always clears loading state', async () => {
    const gateway = createGateway();
    vi.mocked(gateway.listOrders).mockRejectedValueOnce(new Error('Orders unavailable.'));
    const result = createLoader({ gateway });

    await expect(result.loader.load()).resolves.toBeUndefined();
    expect(result.onError).toHaveBeenCalledWith(expect.objectContaining({ message: 'Orders unavailable.' }));
    expect(result.setLoading).toHaveBeenNthCalledWith(1, true);
    expect(result.setLoading).toHaveBeenLastCalledWith(false);
  });
});

describe('loadTradingHistoryRecordDetail', () => {
  it('loads order and fill details through the matching gateway operation', async () => {
    const gateway = createGateway();

    await expect(loadTradingHistoryRecordDetail({
      gateway,
      resource: 'orders',
      record: { id: 'order-1' } as unknown as TradingHistoryRecord,
    })).resolves.toEqual({ id: 'order-detail' });
    await expect(loadTradingHistoryRecordDetail({
      gateway,
      resource: 'fills',
      record: { id: 'fill-1' } as unknown as TradingHistoryRecord,
    })).resolves.toEqual({
      id: 'fill-detail',
      commissions: [],
    });

    expect(gateway.getOrder).toHaveBeenCalledWith('order-1');
    expect(gateway.getFill).toHaveBeenCalledWith('fill-1');
  });

  it('uses the commission list record as its complete detail without an unnecessary request', async () => {
    const gateway = createGateway();
    const record = { id: 42 } as unknown as TradingHistoryRecord;

    await expect(loadTradingHistoryRecordDetail({
      gateway,
      resource: 'commissions',
      record,
    })).resolves.toBe(record);
    expect(gateway.getOrder).not.toHaveBeenCalled();
    expect(gateway.getFill).not.toHaveBeenCalled();
  });
});
