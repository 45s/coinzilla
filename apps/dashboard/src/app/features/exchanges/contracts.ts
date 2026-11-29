export interface ExchangeAccountMetadata {
  readonly providerInstanceId: string;
  readonly providerType: string;
  readonly accountId: string;
  readonly environment: 'testnet' | 'live';
  readonly connected: boolean;
}

export interface ExchangeAccountSnapshot {
  readonly sourceTime: string | number | null;
  readonly balances: readonly unknown[];
}

export interface ExchangeAccountReadErrors {
  readonly accountSnapshot?: string;
  readonly openOrders?: string;
}

export interface ExchangeAccountData extends ExchangeAccountMetadata {
  readonly accountSnapshot: ExchangeAccountSnapshot | null;
  readonly openOrders: readonly unknown[] | null;
  readonly errors: ExchangeAccountReadErrors;
}
