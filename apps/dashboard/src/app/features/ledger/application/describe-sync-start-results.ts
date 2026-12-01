import type { LedgerSyncStartResult } from '../contracts'

function describeAccountScope(result: LedgerSyncStartResult): string {
  const identity = result.providerIdentity;
  const scope = [
    result.environment,
    identity?.providerType,
    identity?.providerInstanceId,
    identity?.accountId,
  ].filter(Boolean);
  return scope.join('/');
}

export function describeLedgerSyncStartResults(
  results: readonly LedgerSyncStartResult[],
): string | null {
  const unavailable = results.filter((result) =>
    result.status === 'unavailable' || result.status === 'failed');
  if (unavailable.length === 0) {
    return null;
  }
  const reasons = unavailable.map((result) => {
    const code = result.code ?? `LEDGER_SYNCHRONIZATION_${result.status.toUpperCase()}`;
    const scope = describeAccountScope(result);
    return scope ? `${scope}: ${code}` : code;
  });
  return `Ledger history synchronization could not start: ${reasons.join('; ')}`;
}
