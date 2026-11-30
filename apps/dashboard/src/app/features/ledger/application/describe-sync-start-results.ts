import type { LedgerSyncStartResult } from '../contracts'

export function describeLedgerSyncStartResults(
  results: readonly LedgerSyncStartResult[],
): string | null {
  const unavailable = results.filter((result) =>
    result.status === 'unavailable' || result.status === 'failed');
  if (unavailable.length === 0) {
    return null;
  }
  const reasons = [...new Set(unavailable.map((result) =>
    result.code ?? `LEDGER_SYNCHRONIZATION_${result.status.toUpperCase()}`))];
  return `Ledger history synchronization could not start: ${reasons.join(', ')}`;
}
