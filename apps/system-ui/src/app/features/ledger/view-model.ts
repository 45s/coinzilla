import type {
  LedgerEnvironment,
  LedgerSyncStartResult,
  LedgerSyncRunStatus,
  LedgerExecution,
} from './contracts';

export function formatLedgerMoney(amount: string | null, assetCode?: string): string {
  if (amount === null) return 'Unavailable';
  const formattedAmount = formatLedgerPositionValue(amount);
  return assetCode ? `${formattedAmount} ${assetCode}` : formattedAmount;
}

/**
 * Formats a broker decimal string for compact position-table display.
 * Keeps arithmetic in decimal-string/BigInt space; source values remain untouched.
 * Non-zero values below the display precision remain visibly non-zero.
 */
export function formatLedgerPositionValue(value: string | null): string {
  if (value === null) return '—';
  const match = /^([+-]?)(\d+)(?:\.(\d*))?$/.exec(value);
  if (!match) return value;

  const [, sign, integerPart, fractionalPart = ''] = match;
  let scaled = BigInt(`${integerPart}${fractionalPart.slice(0, 3).padEnd(3, '0')}`);
  if ((fractionalPart[3] ?? '0') >= '5') {
    scaled += 1n;
  }

  if (scaled === 0n) {
    const isNonZero = /[1-9]/.test(integerPart + fractionalPart);
    if (isNonZero) return sign === '-' ? '-<0.001' : '<0.001';
    return '0.000';
  }

  const whole = (scaled / 1000n).toString();
  const fraction = (scaled % 1000n).toString().padStart(3, '0');
  return `${sign === '-' ? '-' : ''}${whole}.${fraction}`;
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

export function formatLedgerBroker(providerType: string): string {
  const normalized = providerType.trim().toLowerCase();
  if (normalized === 'binance') return 'Binance';
  if (normalized === 'bitunix') return 'Bitunix';
  return providerType;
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
