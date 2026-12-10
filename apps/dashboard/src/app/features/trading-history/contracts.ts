export type TradingEnvironment = 'testnet' | 'live';
export type TradingHistoryResource = 'orders' | 'fills' | 'commissions';

export interface TradingHistoryPagination {
  readonly limit: number;
  readonly offset: number;
  readonly total: number;
  readonly hasMore: boolean;
}

export interface TradingHistoryPage<T> {
  readonly items: readonly T[];
  readonly pagination: TradingHistoryPagination;
}

export interface TradingHistoryMetadata {
  readonly environment: TradingEnvironment;
  readonly records: {
    readonly orders: number;
    readonly fills: number;
    readonly commissions: number;
  };
}

export interface OrderRecord {
  readonly id: string;
  readonly environment: TradingEnvironment;
  readonly providerType: string;
  readonly providerInstanceId: string | null;
  readonly accountId: string | null;
  readonly marketId: string | null;
  readonly marketVenue: string | null;
  readonly symbol: string;
  readonly baseAssetId: string | null;
  readonly baseAssetCode: string | null;
  readonly quoteAssetId: string | null;
  readonly quoteAssetCode: string | null;
  readonly exchangeOrderId: string | null;
  readonly clientOrderId: string | null;
  readonly strategyId: string | null;
  readonly strategyName?: string | null;
  readonly positionId: string | null;
  readonly ownershipPurpose: string | null;
  readonly cycleId: string | null;
  readonly side: 'BUY' | 'SELL';
  readonly orderType: string;
  readonly limitPrice: string | null;
  readonly averageExecutionPrice: string | null;
  readonly originalQuantity: string | null;
  readonly executedQuantity: string | null;
  readonly cumulativeQuoteQuantity: string | null;
  readonly remainingQuantity: string | null;
  readonly status: string;
  readonly exchangeCreatedAt: string | null;
  readonly exchangeAcknowledgedAt: string | null;
  readonly exchangeUpdatedAt: string | null;
  readonly exchangeCompletedAt: string | null;
  readonly exchangeTransactionAt: string | null;
  readonly localFirstObservedAt: string | null;
  readonly firstSourceEventId: string | null;
  readonly lastSourceEventId: string | null;
  readonly lastSourceEventName: string | null;
  readonly lastSourceEventSource: string | null;
  readonly lastSourceEventTimestamp: string | null;
  readonly localLastObservedAt: string | null;
  readonly sourceKind: string | null;
  readonly lastObservedSourceKind: string | null;
  readonly sourceRecordId: string | null;
  readonly migratedAt: string | null;
  readonly lastExecutionType: string | null;
  readonly ingestionSource: string | null;
  readonly lastIngestionSource: string | null;
}

export interface FillCommission {
  readonly id: number;
  readonly fillId: string;
  readonly ordinal: number;
  readonly amount: string;
  readonly assetId: string | null;
  readonly assetCode: string | null;
  readonly quoteValueAmount: string | null;
  readonly quoteValueAssetId: string | null;
  readonly quoteValueAssetCode: string | null;
}

export interface FillRecord {
  readonly id: string;
  readonly canonicalFillId: string | null;
  readonly providerType: string;
  readonly providerInstanceId: string | null;
  readonly accountId: string | null;
  readonly environment: TradingEnvironment;
  readonly marketId: string | null;
  readonly symbol: string;
  readonly exchangeTradeId: string | null;
  readonly exchangeOrderId: string | null;
  readonly clientOrderId: string | null;
  readonly orderId: string | null;
  readonly strategyId: string | null;
  readonly strategyName?: string | null;
  readonly positionId: string | null;
  readonly cycleId: string | null;
  readonly side: 'BUY' | 'SELL';
  readonly executionPrice: string;
  readonly executedBaseQuantity: string;
  readonly executedQuoteQuantity: string;
  readonly liquidityRole: string | null;
  readonly commissionStatus: string;
  readonly exchangeExecutedAt: string | null;
  readonly localObservedAt: string | null;
  readonly lastObservedAt: string | null;
  readonly sourceKind: string | null;
  readonly sourceEventId: string | null;
  readonly lastSourceEventId: string | null;
  readonly sourceEventName: string | null;
  readonly sourceEventSource: string | null;
  readonly sourceEventTimestamp: string | null;
  readonly ingestionSource: string | null;
  readonly lastIngestionSource: string | null;
}

export interface FillDetail extends FillRecord {
  readonly commissions: readonly FillCommission[];
}

export interface CommissionRecord {
  readonly id: number;
  readonly fillId: string;
  readonly ordinal: number;
  readonly amount: string;
  readonly assetId: string | null;
  readonly assetCode: string | null;
  readonly quoteValueAmount: string | null;
  readonly quoteValueAssetId: string | null;
  readonly quoteValueAssetCode: string | null;
  readonly environment: TradingEnvironment;
  readonly providerType: string;
  readonly providerInstanceId: string | null;
  readonly accountId: string | null;
  readonly symbol: string;
  readonly side: 'BUY' | 'SELL';
  readonly exchangeTradeId: string | null;
  readonly exchangeOrderId: string | null;
  readonly strategyId: string | null;
  readonly strategyName?: string | null;
  readonly exchangeExecutedAt: string | null;
  readonly localObservedAt: string | null;
}

export type TradingHistoryRecord = OrderRecord | FillRecord | CommissionRecord;
export type TradingHistoryDetail = OrderRecord | FillDetail | CommissionRecord;
