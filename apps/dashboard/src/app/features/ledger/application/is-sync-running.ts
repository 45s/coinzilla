import type { LedgerSyncStatus } from '../contracts';

export function isLedgerSynchronizationRunning(statuses: readonly LedgerSyncStatus[]): boolean {
  return statuses.some((entry) => entry.status?.status === 'running');
}
