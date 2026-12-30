import type { ExchangeAccountData } from './contracts';

export interface ExchangeBalanceRow {
  readonly code: string;
  readonly free: string;
  readonly locked: string;
  readonly total: string;
}

export interface ExchangeOpenOrderRow {
  readonly symbol: string;
  readonly side: string;
  readonly type: string;
  readonly price: string;
  readonly quantity: string;
  readonly executed: string;
  readonly remaining: string;
  readonly status: string;
}

export interface ExchangeAccountFilters {
  readonly accounts: readonly ExchangeAccountData[];
  readonly searchQuery: string;
  readonly connectionFilter: 'all' | 'connected' | 'disconnected';
  readonly environmentFilter: 'all' | 'testnet' | 'live';
  readonly favoritesOnly: boolean;
  readonly favorites: ReadonlySet<string>;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' ? value as Record<string, unknown> : {};
}

function readAmount(value: unknown): string {
  const record = asRecord(value);
  const amount = record['amount'] ?? value;
  return typeof amount === 'string' || typeof amount === 'number' ? String(amount) : '—';
}

export function filterExchangeAccounts(input: ExchangeAccountFilters): ExchangeAccountData[] {
  const query = input.searchQuery.trim().toLowerCase();
  return input.accounts.filter((account) => {
    const searchable = [
      account.providerType,
      account.providerInstanceId,
      account.accountId,
      account.environment,
    ].join(' ').toLowerCase();
    if (query && !searchable.includes(query)) return false;
    if (input.connectionFilter === 'connected' && !account.connected) return false;
    if (input.connectionFilter === 'disconnected' && account.connected) return false;
    if (input.environmentFilter !== 'all' && account.environment !== input.environmentFilter) return false;
    if (input.favoritesOnly && !input.favorites.has(account.providerInstanceId)) return false;
    return true;
  }).sort((left, right) => {
    const favoriteOrder = Number(input.favorites.has(right.providerInstanceId))
      - Number(input.favorites.has(left.providerInstanceId));
    return favoriteOrder
      || left.providerType.localeCompare(right.providerType)
      || left.accountId.localeCompare(right.accountId);
  });
}

export function readExchangeBalances(account: ExchangeAccountData): readonly ExchangeBalanceRow[] {
  const balances = account.accountSnapshot?.balances;
  if (!Array.isArray(balances)) return [];
  return balances.map((value) => {
    const balance = asRecord(value);
    const asset = asRecord(balance['asset']);
    return {
      code: typeof asset['code'] === 'string' ? asset['code'] : 'Unknown asset',
      free: readAmount(balance['free']),
      locked: readAmount(balance['locked']),
      total: readAmount(balance['total']),
    };
  }).filter((balance) => balance.code !== 'Unknown asset'
    || balance.free !== '—' || balance.locked !== '—' || balance.total !== '—');
}

export function readExchangeOpenOrders(account: ExchangeAccountData): readonly ExchangeOpenOrderRow[] {
  if (!Array.isArray(account.openOrders)) return [];
  return account.openOrders.map((value) => {
    const order = asRecord(value);
    return {
      symbol: String(order['symbol'] ?? '—'),
      side: String(order['side'] ?? '—'),
      type: String(order['type'] ?? order['orderType'] ?? '—'),
      price: readAmount(order['price'] ?? order['limitPrice']),
      quantity: readAmount(order['originalQuantity'] ?? order['quantity'] ?? order['amount']),
      executed: readAmount(order['executedQuantity'] ?? order['filledQuantity']),
      remaining: readAmount(order['remainingQuantity']),
      status: String(order['status'] ?? '—'),
    };
  });
}
