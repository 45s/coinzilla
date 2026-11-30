import type {
  LedgerSnapshot,
  LedgerStorageStatus,
  LedgerSyncStartResult,
  LedgerSyncStatus,
} from '../contracts';

export interface LedgerGateway {
  getSnapshot(): Promise<LedgerSnapshot>;
  getStorageStatus(): Promise<LedgerStorageStatus>;
  startSynchronization(): Promise<readonly LedgerSyncStartResult[]>;
  getSynchronizationStatuses(): Promise<readonly LedgerSyncStatus[]>;
}
