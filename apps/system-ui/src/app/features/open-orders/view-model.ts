import type { ExchangeAccountData } from '../exchanges/contracts';

export interface OpenOrderRow {
  readonly key: string;
  readonly account: ExchangeAccountData;
  readonly raw: Record<string, unknown>;
  readonly brokerOrderId: string | null;
  readonly symbol: string;
  readonly side: string;
  readonly type: string;
  readonly price: string;
  readonly quantity: string;
  readonly executed: string;
  readonly remaining: string;
  readonly status: string;
}

export interface OrderGroup {
  readonly account: ExchangeAccountData;
  readonly orders: readonly OpenOrderRow[];
}

export interface OpenOrdersViewModelInput {
  readonly accounts: readonly ExchangeAccountData[];
  readonly searchQuery: string;
  readonly providerFilter: string;
  readonly sideFilter: 'all' | 'BUY' | 'SELL';
  readonly statusFilter: string;
}

export interface OpenOrdersViewModel {
  readonly totalOpenOrders: number;
  readonly statusOptions: readonly string[];
  readonly providerOptions: readonly { readonly value: string; readonly label: string }[];
  readonly orderGroups: readonly OrderGroup[];
  readonly visibleOrderCount: number;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' ? value as Record<string, unknown> : {};
}

function readText(value: unknown): string {
  return typeof value === 'string' || typeof value === 'number' ? String(value) : '—';
}

function readAmount(value: unknown): string {
  const record = asRecord(value);
  return readText(record['amount'] ?? value);
}

function createOpenOrderRow({ account, value, index }: {
  readonly account: ExchangeAccountData;
  readonly value: unknown;
  readonly index: number;
}): OpenOrderRow {
  const order = asRecord(value);
  const symbol = readText(order['symbol']);
  const side = readText(order['side']);
  const brokerOrderId = order['exchangeOrderId'] ?? order['orderId'] ?? order['id'];
  const orderId = brokerOrderId ?? order['clientOrderId'];
  return {
    key: [account.providerInstanceId, account.accountId, account.environment, symbol, orderId === null || orderId === undefined ? `${side}-${index}` : String(orderId)].join(":"),
    account,
    raw: order,
    brokerOrderId: brokerOrderId === null || brokerOrderId === undefined ? null : String(brokerOrderId),
    symbol,
    side,
    type: readText(order['type'] ?? order['orderType']),
    price: readAmount(order['price'] ?? order['limitPrice']),
    quantity: readAmount(order['originalQuantity'] ?? order['quantity'] ?? order['amount']),
    executed: readAmount(order['executedQuantity'] ?? order['filledQuantity']),
    remaining: readAmount(order['remainingQuantity']),
    status: readText(order['status']),
  };
}

export function buildOpenOrdersViewModel(input: OpenOrdersViewModelInput): OpenOrdersViewModel {
  const query = input.searchQuery.trim().toLowerCase();
  const statusOptions = [...new Set(input.accounts.flatMap((account) =>
    (account.openOrders ?? []).map((value) => readText(asRecord(value)['status']))
      .filter((status) => status !== '—'),
  ))].sort();
  const providerOptions = input.accounts.map((account) => ({
    value: account.providerInstanceId,
    label: `${account.providerType} · ${account.accountId} · ${account.environment.toUpperCase()}`,
  }));
  const orderGroups = input.accounts.map((account) => {
    const orders = (account.openOrders ?? []).map((value, index) =>
      createOpenOrderRow({ account, value, index }),
    ).filter((order) => {
      const searchable = [order.symbol, order.side, order.type, order.status, order.key]
        .join(' ').toLowerCase();
      if (query && !searchable.includes(query)) return false;
      if (input.providerFilter !== 'all' && account.providerInstanceId !== input.providerFilter) return false;
      if (input.sideFilter !== 'all' && order.side !== input.sideFilter) return false;
      if (input.statusFilter !== 'all' && order.status !== input.statusFilter) return false;
      return true;
    });
    return { account, orders };
  }).filter((group) => (input.providerFilter === 'all'
    || group.account.providerInstanceId === input.providerFilter)
    && (group.orders.length > 0 || group.account.errors.openOrders !== undefined));
  return {
    totalOpenOrders: input.accounts.reduce((total, account) =>
      total + (account.openOrders?.length ?? 0), 0),
    statusOptions,
    providerOptions,
    orderGroups,
    visibleOrderCount: orderGroups.reduce((total, group) => total + group.orders.length, 0),
  };
}

export function createOrderDetailsJson({ selectedOrder }: {
  readonly selectedOrder: OpenOrderRow | null;
}): string {
  if (!selectedOrder) return '';
  return JSON.stringify({
    provider: {
      providerType: selectedOrder.account.providerType,
      providerInstanceId: selectedOrder.account.providerInstanceId,
      accountId: selectedOrder.account.accountId,
      environment: selectedOrder.account.environment,
    },
    order: selectedOrder.raw,
  }, null, 2);
}
