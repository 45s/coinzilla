export type LedgerEnvironment = 'testnet' | 'live';
export type LedgerSide = 'BUY' | 'SELL';
export type LedgerSyncState = 'running' | 'completed' | 'partially_completed' | 'failed';

export interface LedgerProviderIdentity {
  readonly providerType: string;
  readonly providerInstanceId: string;
  readonly accountId: string;
}

export interface LedgerScope {
  readonly environment: LedgerEnvironment;
  readonly providerIdentity: LedgerProviderIdentity;
}

export interface LedgerAsset {
  readonly id: string;
  readonly code: string;
}

export interface LedgerMoney {
  readonly amount: string;
  readonly asset: LedgerAsset;
}

export interface LedgerCommission {
  readonly amount: LedgerMoney;
  readonly quoteValue: LedgerMoney | null;
}

export interface LedgerExecution {
  readonly id: string;
  readonly environment: LedgerEnvironment;
  readonly providerType: string;
  readonly providerInstanceId: string;
  readonly accountId: string;
  readonly marketId: string;
  readonly market: {
    readonly id: string;
    readonly venue: string;
    readonly symbol: string;
    readonly baseAsset: LedgerAsset;
    readonly quoteAsset: LedgerAsset;
  };
  readonly symbol: string;
  readonly tradeId: string;
  readonly brokerOrderId: string | null;
  readonly clientOrderId: string | null;
  readonly side: LedgerSide;
  readonly price: LedgerMoney;
  readonly quantity: LedgerMoney;
  readonly quoteQuantity: LedgerMoney;
  readonly liquidityRole: string | null;
  readonly commissionStatus: string;
  readonly executedAt: number;
  readonly commissions: readonly LedgerCommission[];
}

export interface LedgerFeeTotal {
  readonly assetId: string;
  readonly assetCode: string;
  readonly amount: string;
  readonly quoteValueAmount: string | null;
  readonly valuationStatus: 'complete' | 'incomplete' | 'not_required';
}

export interface LedgerHistoryCoverage {
  readonly status: 'available_history_only' | 'complete' | 'rebuilding';
  readonly complete: boolean;
  readonly retentionVerified: boolean;
  readonly reason: string;
}

export interface LedgerProjectionConvergence {
  readonly state: 'single_store' | 'converged' | 'diverged';
  readonly stores: Readonly<Record<string, {
    readonly positions: number;
    readonly pendingOrders: number;
  }>>;
}

export interface LedgerAccountProjectionConvergence extends LedgerScope, LedgerProjectionConvergence {}

export interface LedgerPendingOrder extends LedgerProviderIdentity {
  readonly environment: LedgerEnvironment;
  readonly marketId: string | null;
  readonly symbol: string | null;
  readonly brokerOrderId: string;
  readonly clientOrderId: string | null;
  readonly side: LedgerSide;
  readonly status: string;
  readonly reconciliationState: 'pending' | 'awaiting_fill_reconciliation';
  readonly price: string | null;
  readonly quantity: string | null;
  readonly executedQuantity: string | null;
  readonly reconciledFillQuantity: string;
  readonly lastReconciledTradeId: string | null;
  readonly remainingQuantity: string | null;
  readonly createdAt: string | null;
  readonly updatedAt: string | null;
}

export interface AvailableMarketSummary {
  readonly environment: LedgerEnvironment;
  readonly providerType: string;
  readonly providerInstanceId: string;
  readonly accountId: string;
  readonly marketId: string;
  readonly symbol: string;
  readonly baseAssetCode: string;
  readonly quoteAssetCode: string;
  readonly accountingStatus: 'available';
  readonly executionCount?: number;
  readonly buyExecutionCount?: number;
  readonly sellExecutionCount?: number;
  readonly totalBoughtQuantity: string;
  readonly totalBoughtValue: string;
  readonly averageBuyPrice: string | null;
  readonly totalSoldQuantity: string;
  readonly totalSoldValue: string;
  readonly averageSellPrice: string | null;
  readonly realizedProfitLoss: string;
  readonly remainingQuantity: string;
  readonly remainingCostBasis: string;
  readonly averageEntryPrice: string | null;
  readonly hasActivePosition: boolean;
  readonly feesByAsset?: readonly LedgerFeeTotal[];
  readonly coverage?: LedgerHistoryCoverage;
  readonly projectionVersion?: number;
  readonly lastOrderId?: string | null;
  readonly lastTradeId?: string | null;
  readonly lastExecutedAt?: number | null;
}

export interface UnavailableMarketSummary {
  readonly environment: LedgerEnvironment;
  readonly providerType: string;
  readonly providerInstanceId: string;
  readonly accountId: string;
  readonly marketId: string;
  readonly symbol: string;
  readonly baseAssetCode: string;
  readonly quoteAssetCode: string;
  readonly accountingStatus: 'unavailable';
  readonly executionCount?: number;
  readonly buyExecutionCount?: number;
  readonly sellExecutionCount?: number;
  readonly coverage?: LedgerHistoryCoverage;
  readonly errorCode: string;
}

export type LedgerMarketSummary = AvailableMarketSummary | UnavailableMarketSummary;

export interface LedgerPosition {
  readonly environment: LedgerEnvironment;
  readonly providerType: string;
  readonly providerInstanceId: string;
  readonly accountId: string;
  readonly marketId: string;
  readonly symbol: string;
  readonly baseAssetCode: string;
  readonly quoteAssetCode: string;
  readonly remainingQuantity: string;
  readonly averageEntryPrice: string | null;
  readonly remainingCostBasis: string;
  readonly currentPrice: string | null;
  readonly unrealizedProfitLoss: string | null;
  readonly valuationStatus: 'available' | 'unavailable';
  readonly feesByAsset?: readonly LedgerFeeTotal[];
}

export interface LedgerSyncRunStatus {
  readonly runId: string;
  readonly status: LedgerSyncState;
  readonly startedAt: string;
  readonly completedAt: string | null;
  readonly marketsAttempted: readonly string[];
  readonly marketsQueried: readonly string[];
  readonly marketsFailed: readonly string[];
  readonly ordersObserved: number;
  readonly fillsObserved: number;
  readonly fillsPersisted: number;
  readonly executionsInserted: number;
  readonly executionsDuplicate: number;
  readonly currentMarket?: string | null;
  readonly lastPersistedOrderId?: string | null;
  readonly lastPersistedOrderMarket?: string | null;
  readonly lastPersistedTradeId?: string | null;
  readonly lastExecutedAt?: number | null;
  readonly lastSuccessfulSyncAt?: string | null;
  readonly errorCode: string | null;
}

export interface LedgerSyncStatus {
  readonly environment: LedgerEnvironment;
  readonly providerIdentity: LedgerProviderIdentity;
  readonly status: LedgerSyncRunStatus | null;
  readonly projectionConvergence?: LedgerProjectionConvergence;
}

export interface LedgerSyncStartResult {
  readonly environment?: LedgerEnvironment;
  readonly status: LedgerSyncState | 'already_running' | 'unavailable';
  readonly runId?: string;
  readonly code?: string;
  readonly providerIdentity?: LedgerProviderIdentity;
}

export interface LedgerSnapshot {
  readonly marketSummaries: readonly LedgerMarketSummary[];
  readonly positions: readonly LedgerPosition[];
  readonly pendingOrders?: readonly LedgerPendingOrder[];
  readonly executions: readonly LedgerExecution[];
  readonly executionHistoryAvailable?: boolean;
  readonly syncStatuses: readonly LedgerSyncStatus[];
  readonly storageStatus?: LedgerStorageStatus;
  readonly projectionConvergence?: readonly LedgerAccountProjectionConvergence[];
}

export interface LedgerStorageStoreStatus {
  readonly state: 'not_configured' | 'connected' | 'degraded' | 'unavailable' | 'initializing' | 'initialization_failed' | 'misconfigured' | 'disabled';
  readonly configured: boolean;
  readonly provider: 'mongodb' | 'sqlite';
  readonly databaseName: string | null;
  readonly checkedAt: string;
  readonly latencyMs: number | null;
  readonly collections: {
    readonly executions?: boolean;
    readonly orders?: boolean;
    readonly positions?: boolean;
    readonly positionRebuilds?: boolean;
    readonly syncCursors?: boolean;
    readonly syncStatuses?: boolean;
  } | null;
  readonly errorCode: string | null;
  readonly failedOperation?: string | null;
  readonly diagnostic?: {
    readonly errorName: string;
    readonly errorCode: string | null;
    readonly causeChain: readonly {
      readonly name: string;
      readonly code: string | null;
      readonly message: string;
    }[];
  } | null;
}

export interface LedgerStorageStatus {
  readonly state: 'not_configured' | 'connected' | 'degraded' | 'unavailable' | 'initializing' | 'initialization_failed' | 'misconfigured' | 'disabled';
  readonly stores?: {
    readonly mongodb: LedgerStorageStoreStatus;
    readonly sqlite: LedgerStorageStoreStatus;
  };
  readonly configuredStoreCount?: number;
  readonly connectedStoreCount?: number;
  readonly configured?: boolean;
  readonly databaseName?: string | null;
  readonly checkedAt?: string;
  readonly latencyMs?: number | null;
  readonly collections?: LedgerStorageStoreStatus['collections'];
  readonly errorCode?: string | null;
}
