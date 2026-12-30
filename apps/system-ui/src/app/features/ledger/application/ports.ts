import type { ExchangeAccountPositions } from '../../exchanges/contracts';
import type {
  LedgerSnapshot,
  LedgerStorageStatus,
  LedgerSyncStartResult,
  LedgerSyncStatus,
} from '../contracts';

export interface BinancePositionGateway {
  getBinancePositions(
    providerInstanceId: string,
    options?: { readonly forceRefresh?: boolean },
  ): Promise<ExchangeAccountPositions>;
}

export interface LedgerGateway {
  getSnapshot(): Promise<LedgerSnapshot>;
  getStorageStatus(): Promise<LedgerStorageStatus>;
  startSynchronization(options?: { readonly rebuild?: boolean }): Promise<readonly LedgerSyncStartResult[]>;
  getSynchronizationStatuses(): Promise<readonly LedgerSyncStatus[]>;
}
