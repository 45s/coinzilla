import type { LedgerSyncStartResult, LedgerSyncStatus } from '../contracts';

export function isLedgerSynchronizationRunning(
  statuses: readonly LedgerSyncStatus[],
  startResults: readonly LedgerSyncStartResult[] = [],
): boolean {
  return statuses.some((entry) => entry.status?.status === 'running')
    || startResults.some((entry) => entry.status === 'running' || entry.status === 'already_running');
}
