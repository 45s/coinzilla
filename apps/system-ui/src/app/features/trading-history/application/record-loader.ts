import type {
  CommissionRecord,
  FillDetail,
  FillRecord,
  OrderRecord,
  TradingHistoryDetail,
  TradingHistoryPage,
  TradingHistoryRecord,
  TradingHistoryResource,
} from '../contracts';

export const TRADING_HISTORY_PAGE_SIZE = 25;

export interface TradingHistoryRecordQuery {
  readonly resource: TradingHistoryResource;
  readonly filters: Readonly<Record<string, string>>;
  readonly limit: number;
  readonly offset: number;
}

export interface TradingHistoryRecordGateway {
  listOrders(query: TradingHistoryRecordQuery): Promise<TradingHistoryPage<OrderRecord>>;
  listFills(query: TradingHistoryRecordQuery): Promise<TradingHistoryPage<FillRecord>>;
  listCommissions(query: TradingHistoryRecordQuery): Promise<TradingHistoryPage<CommissionRecord>>;
  getOrder(id: string): Promise<OrderRecord>;
  getFill(id: string): Promise<FillDetail>;
}

export interface TradingHistoryRecordLoaderOptions {
  readonly gateway: TradingHistoryRecordGateway;
  readonly getQuery: () => TradingHistoryRecordQuery;
  readonly isConnected: () => boolean;
  readonly setPage: (page: TradingHistoryPage<TradingHistoryRecord>) => void;
  readonly setLoading: (loading: boolean) => void;
  readonly clearError: () => void;
  readonly onError: (error: unknown) => void;
}

export interface TradingHistoryRecordLoader {
  load(input?: { readonly force?: boolean }): Promise<void>;
}

function queryKey(query: TradingHistoryRecordQuery): string {
  return JSON.stringify(query);
}

async function loadPage(
  gateway: TradingHistoryRecordGateway,
  query: TradingHistoryRecordQuery,
): Promise<TradingHistoryPage<TradingHistoryRecord>> {
  if (query.resource === 'orders') {
    return gateway.listOrders(query);
  }
  if (query.resource === 'fills') {
    return gateway.listFills(query);
  }
  return gateway.listCommissions(query);
}

export function createTradingHistoryRecordLoader(
  options: TradingHistoryRecordLoaderOptions,
): TradingHistoryRecordLoader {
  let refreshPromise: Promise<void> | null = null;
  let refreshPending = false;
  let activeQueryKey: string | null = null;

  async function loadCurrentPage(): Promise<void> {
    options.clearError();
    try {
      const page = await loadPage(options.gateway, options.getQuery());
      options.setPage(page);
    } catch (error) {
      options.onError(error);
    }
  }

  async function drainRefreshes(): Promise<void> {
    options.setLoading(true);
    try {
      do {
        refreshPending = false;
        activeQueryKey = queryKey(options.getQuery());
        await loadCurrentPage();
      } while (
        options.isConnected()
        && (refreshPending || queryKey(options.getQuery()) !== activeQueryKey)
      );
    } finally {
      options.setLoading(false);
      refreshPromise = null;
      activeQueryKey = null;
    }
  }

  function load(input: { readonly force?: boolean } = {}): Promise<void> {
    if (!options.isConnected()) {
      return Promise.resolve();
    }

    const nextQueryKey = queryKey(options.getQuery());
    if (refreshPromise !== null) {
      if (input.force === true || nextQueryKey !== activeQueryKey) {
        refreshPending = true;
      }
      return refreshPromise;
    }

    activeQueryKey = nextQueryKey;
    refreshPromise = drainRefreshes();
    return refreshPromise;
  }

  return { load };
}

export async function loadTradingHistoryRecordDetail(input: {
  readonly gateway: TradingHistoryRecordGateway;
  readonly resource: TradingHistoryResource;
  readonly record: TradingHistoryRecord;
}): Promise<TradingHistoryDetail> {
  if (input.resource === 'orders') {
    return input.gateway.getOrder(String(input.record.id));
  }
  if (input.resource === 'fills') {
    return input.gateway.getFill(String(input.record.id));
  }
  return input.record as CommissionRecord;
}
