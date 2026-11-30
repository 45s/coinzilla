import type {
  LedgerEnvironment,
  LedgerSyncStartResult,
  LedgerSyncRunStatus,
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
