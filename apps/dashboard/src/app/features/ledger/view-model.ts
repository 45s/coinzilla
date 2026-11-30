import type {
  LedgerEnvironment,
  LedgerSyncStartResult,
  LedgerSyncRunStatus,
  LedgerExecution,
} from './contracts';

export function formatLedgerMoney(amount: string | null, assetCode?: string): string {
  if (amount === null) return 'Unavailable';
  return assetCode ? `${amount} ${assetCode}` : amount;
}

export function formatLedgerTimestamp(timestamp: number | null): string {
  if (timestamp === null || !Number.isSafeInteger(timestamp) || timestamp < 0) {
    return 'Unavailable';
  }
  return new Date(timestamp).toLocaleString();
}

export function formatLedgerEnvironment(environment: LedgerEnvironment): string {
  return environment === 'live' ? 'LIVE' : 'TESTNET';
}

export function formatLedgerSyncStatus(
  status: LedgerSyncRunStatus['status'] | LedgerSyncStartResult['status'] | null,
): string {
  if (status === null) return 'Not synchronized';
  if (status === 'partially_completed') return 'Partially completed';
  if (status === 'already_running') return 'Already running';
  return status[0].toUpperCase() + status.slice(1);
}

export function formatLedgerAccount({
  environment,
  providerType,
  providerInstanceId,
  accountId,
}: {
  readonly environment: LedgerEnvironment;
  readonly providerType: string;
  readonly providerInstanceId: string;
  readonly accountId: string;
}): string {
  return `${formatLedgerEnvironment(environment)} · ${providerType} · ${providerInstanceId} · ${accountId}`;
}

export function formatLedgerCommissionSummary(execution: LedgerExecution): string {
  if (execution.commissions.length === 0) {
    return execution.commissionStatus === 'COMPLETE' ? 'No fee' : 'Not recorded';
  }
  return execution.commissions.map((commission) =>
    formatLedgerMoney(commission.amount.amount, commission.amount.asset.code)).join(', ');
}
