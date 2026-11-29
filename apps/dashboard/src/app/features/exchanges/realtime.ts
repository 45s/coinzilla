import type { ExchangeAccountData } from './contracts';

export type ExchangeAccountsParseResult =
  | { readonly kind: 'snapshot'; readonly observedAt: string; readonly accounts: readonly ExchangeAccountData[] }
  | { readonly kind: 'ignored' }
  | { readonly kind: 'invalid-json' };

export function parseExchangeAccountsMessage(_serializedMessage: string): ExchangeAccountsParseResult {
  return { kind: 'ignored' };
}

export function exchangeReconnectDelayMs(_attempt: number): number {
  return 0;
}
