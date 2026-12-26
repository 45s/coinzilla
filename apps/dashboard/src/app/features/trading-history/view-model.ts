import type {
  CommissionRecord,
  TradingHistoryDetail,
  TradingHistoryRecord,
  TradingHistoryResource,
} from './contracts';

export interface TradingHistoryDetailEntry {
  readonly label: string;
  readonly value: string;
}

function labelFor(key: string): string {
  return key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/^./, (first) => first.toUpperCase());
}

export function createTradingHistoryDetailEntries({ record }: {
  readonly record: TradingHistoryDetail | TradingHistoryRecord | null;
}): readonly TradingHistoryDetailEntry[] {
  if (!record) return [];
  return Object.entries(record)
    .filter(([key, value]) => key !== 'id' && key !== 'commissions' && (value === null || typeof value !== 'object'))
    .map(([key, value]) => ({
      label: labelFor(key),
      value: value === null ? 'Not recorded' : String(value),
    }));
}

export function createTradingHistoryFilters(input: {
  readonly resource: TradingHistoryResource;
  readonly symbol: string;
  readonly side: string;
  readonly status: string;
  readonly asset: string;
}): Readonly<Record<string, string>> {
  const filters: Record<string, string> = {};
  const symbol = input.symbol.trim();
  const side = input.side;
  const status = input.status.trim();
  const asset = input.asset.trim();

  if (symbol) filters['symbol'] = symbol;
  if (side) filters['side'] = side;
  if (input.resource === 'orders' && status) filters['status'] = status;
  if (input.resource === 'fills' && status) filters['commissionStatus'] = status;
  if (input.resource === 'commissions' && asset) filters['assetCode'] = asset;
  return filters;
}

export function formatTradingHistoryAmountLabel({ resource }: {
  readonly resource: TradingHistoryResource;
}): string {
  if (resource === 'orders') return 'Executed / original';
  if (resource === 'fills') return 'Base quantity';
  return 'Fee amount';
}

export function formatTradingHistoryQuoteAmount({ record }: {
  readonly record: TradingHistoryRecord;
}): string {
  if ('executedQuoteQuantity' in record) return record.executedQuoteQuantity;
  if ('cumulativeQuoteQuantity' in record) return record.cumulativeQuoteQuantity ?? 'Not recorded';
  return 'Not recorded';
}

export function formatTradingHistoryTradeReference({ record }: {
  readonly record: TradingHistoryRecord;
}): string {
  return 'exchangeTradeId' in record && record.exchangeTradeId ? `Trade ID ${record.exchangeTradeId}` : 'Not recorded';
}

export function formatTradingHistoryOrderReference({ record }: {
  readonly record: TradingHistoryRecord;
}): string {
  if ('exchangeOrderId' in record && record.exchangeOrderId) return `Order ID ${record.exchangeOrderId}`;
  if ('clientOrderId' in record && record.clientOrderId) return `Client ID ${record.clientOrderId}`;
  return 'Not recorded';
}

export function formatTradingHistoryPriceLabel({ resource }: {
  readonly resource: TradingHistoryResource;
}): string {
  if (resource === 'orders') return 'Limit price';
  if (resource === 'fills') return 'Execution price';
  return 'Quote valuation';
}

export function formatTradingHistoryStatusLabel({ resource }: {
  readonly resource: TradingHistoryResource;
}): string {
  if (resource === 'orders') return 'Order status';
  if (resource === 'fills') return 'Commission status';
  return 'Asset';
}

export function formatTradingHistoryReference({ record }: {
  readonly record: TradingHistoryRecord;
}): string {
  if ('exchangeTradeId' in record && record.exchangeTradeId) {
    return `Trade ${record.exchangeTradeId}`;
  }
  if ('exchangeOrderId' in record && record.exchangeOrderId) {
    return `Order ${record.exchangeOrderId}`;
  }
  if ('clientOrderId' in record && record.clientOrderId) {
    return `Client ${record.clientOrderId}`;
  }
  const id = String(record.id);
  const shortenedId = id.length > 18 ? `${id.slice(0, 10)}…${id.slice(-6)}` : id;
  return `Record ${shortenedId}`;
}

export function formatTradingHistoryStatus({ record }: {
  readonly record: TradingHistoryRecord;
}): string {
  if ('status' in record) return record.status;
  if ('commissionStatus' in record) return record.commissionStatus;
  return '—';
}

export function formatTradingHistoryAmount({ record }: {
  readonly record: TradingHistoryRecord;
}): string {
  if ('amount' in record) return record.amount;
  if ('executedBaseQuantity' in record) return record.executedBaseQuantity;
  const order = record as Extract<TradingHistoryRecord, { readonly originalQuantity?: string | null }>;
  const executed = order.executedQuantity ?? 'Not recorded';
  const original = order.originalQuantity ?? 'Not recorded';
  return `${executed} / ${original}`;
}

export function formatTradingHistoryPrice({ record }: {
  readonly record: TradingHistoryRecord;
}): string {
  if ('executionPrice' in record) return record.executionPrice;
  if ('limitPrice' in record) return record.limitPrice ?? 'Not recorded';
  const commission = record as CommissionRecord;
  return commission.quoteValueAmount ?? 'Not recorded';
}

export function formatTradingHistoryAsset({ record }: {
  readonly record: TradingHistoryRecord;
}): string {
  return 'assetCode' in record ? record.assetCode ?? 'Not recorded' : 'Not recorded';
}

export function formatTradingHistoryTimestamp({ record }: {
  readonly record: TradingHistoryRecord;
}): string {
  if ('exchangeCreatedAt' in record) {
    return record.exchangeCreatedAt ?? record.localFirstObservedAt ?? 'Not recorded';
  }
  if ('exchangeExecutedAt' in record) {
    return record.exchangeExecutedAt
      ?? ('localObservedAt' in record ? record.localObservedAt : null)
      ?? 'Not recorded';
  }
  return 'Not recorded';
}
