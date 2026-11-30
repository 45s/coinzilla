import type {
  LedgerSnapshot,
  LedgerSyncStartResult,
  LedgerSyncStatus,
} from '../contracts';

export interface LedgerGateway {
  getSnapshot(): Promise<LedgerSnapshot>;
  startSynchronization(): Promise<readonly LedgerSyncStartResult[]>;
  getSynchronizationStatuses(): Promise<readonly LedgerSyncStatus[]>;
}
