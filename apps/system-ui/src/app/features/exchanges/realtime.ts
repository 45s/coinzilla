import type { ExchangeAccountData } from './contracts';

export type ExchangeAccountsParseResult =
  | {
      readonly kind: 'snapshot';
      readonly observedAt: string;
      readonly accounts: readonly ExchangeAccountData[];
    }
  | { readonly kind: 'ignored' }
  | { readonly kind: 'invalid-json' };

interface ExchangeAccountsMessage {
  readonly type: 'exchange-accounts.snapshot' | 'exchange-accounts.updated';
  readonly observedAt: string;
  readonly accounts: readonly ExchangeAccountData[];
}

const RECONNECT_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 16_000, 30_000];

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isExchangeAccount(value: unknown): value is ExchangeAccountData {
  if (!isRecord(value)) {
    return false;
  }
  return typeof value['providerInstanceId'] === 'string'
    && typeof value['providerType'] === 'string'
    && typeof value['accountId'] === 'string'
    && (value['environment'] === 'testnet' || value['environment'] === 'live')
    && typeof value['connected'] === 'boolean'
    && (value['accountSnapshot'] === null || isRecord(value['accountSnapshot']))
    && (value['openOrders'] === null || Array.isArray(value['openOrders']))
    && isRecord(value['errors']);
}

function isExchangeAccountsMessage(value: unknown): value is ExchangeAccountsMessage {
  if (!isRecord(value)) {
    return false;
  }
  return (value['type'] === 'exchange-accounts.snapshot' || value['type'] === 'exchange-accounts.updated')
    && typeof value['observedAt'] === 'string'
    && Array.isArray(value['accounts'])
    && value['accounts'].every(isExchangeAccount);
}

export function parseExchangeAccountsMessage(serializedMessage: string): ExchangeAccountsParseResult {
  let value: unknown;
  try {
    value = JSON.parse(serializedMessage);
  } catch {
    return { kind: 'invalid-json' };
  }
  if (!isExchangeAccountsMessage(value)) {
    return { kind: 'ignored' };
  }
  return {
    kind: 'snapshot',
    observedAt: value.observedAt,
    accounts: value.accounts,
  };
}

export function exchangeReconnectDelayMs(attempt: number): number {
  const normalizedAttempt = Number.isSafeInteger(attempt) ? Math.max(0, attempt) : 0;
  const index = Math.min(normalizedAttempt, RECONNECT_DELAYS_MS.length - 1);
  return RECONNECT_DELAYS_MS[index] ?? RECONNECT_DELAYS_MS[0] ?? 1_000;
}

export function exchangeReconnectStatus(attempt: number): 'offline' | 'reconnecting' {
  const normalizedAttempt = Number.isSafeInteger(attempt) ? Math.max(0, attempt) : 0;
  return normalizedAttempt + 1 >= RECONNECT_DELAYS_MS.length ? 'offline' : 'reconnecting';
}
