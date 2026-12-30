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

export interface ExchangeAccountPosition {
  readonly symbol: string;
  readonly baseAssetCode: string;
  readonly quoteAssetCode: string;
  readonly accountingStatus: 'available' | 'unavailable';
  readonly positionStatus: 'open' | 'closed' | 'unavailable';
  readonly errorCode: string | null;
  readonly quantity: string | null;
  readonly totalBoughtQuantity: string | null;
  readonly totalSoldQuantity: string | null;
  readonly averagePrice: string | null;
  readonly invested: string | null;
  readonly currentPrice: string | null;
  readonly realizedProfitLoss: string | null;
  readonly unrealizedProfitLoss: string | null;
  readonly unrealizedProfitLossPercent: string | null;
  readonly fees: readonly { readonly assetCode: string; readonly amount: string }[];
  readonly valuationStatus: 'available' | 'unavailable';
}

export interface ExchangeAccountPositions {
  readonly status: 'available' | 'partially_unavailable' | 'unavailable';
  readonly source: 'BINANCE_SPOT_EXECUTIONS';
  readonly providerInstanceId: string | null;
  readonly accountId: string | null;
  readonly environment: 'testnet' | 'live' | null;
  readonly historyStartTime: number;
  readonly marketsQueried: readonly string[];
  readonly marketHistoryPagesComplete: boolean;
  readonly marketUniverseComplete: false;
  readonly complete: false;
  readonly observedAt: string;
  readonly errorCode: string | null;
  readonly positions: readonly ExchangeAccountPosition[];
}
