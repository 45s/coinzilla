export type TradingHistoryEventParseResult =
  | { readonly kind: 'updated'; readonly resources: readonly string[] }
  | { readonly kind: 'ignored' }
  | { readonly kind: 'invalid' };

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Parses only the Trading History invalidation event consumed by the Dashboard. */
export function parseTradingHistoryUpdatedEvent({ serializedMessage }: {
  readonly serializedMessage: string;
}): TradingHistoryEventParseResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(serializedMessage);
  } catch {
    return { kind: 'invalid' };
  }
  if (!isRecord(parsed)) return { kind: 'invalid' };
  if (parsed['type'] !== 'trading-history.updated') return { kind: 'ignored' };
  const resources = Array.isArray(parsed['resources'])
    ? parsed['resources'].filter((resource): resource is string => typeof resource === 'string')
    : [];
  return { kind: 'updated', resources };
}

const RECONNECT_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 16_000, 30_000];

export const TRADING_HISTORY_METADATA_REFRESH_DELAY_MS = 250;

export function tradingHistoryReconnectDelayMs(attempt: number): number {
  const normalizedAttempt = Number.isSafeInteger(attempt) ? Math.max(0, attempt) : 0;
  const index = Math.min(normalizedAttempt, RECONNECT_DELAYS_MS.length - 1);
  return RECONNECT_DELAYS_MS[index] ?? RECONNECT_DELAYS_MS[0] ?? 1_000;
}

export function tradingHistoryReconnectStatus(attempt: number): 'offline' | 'reconnecting' {
  const normalizedAttempt = Number.isSafeInteger(attempt) ? Math.max(0, attempt) : 0;
  return normalizedAttempt + 1 >= RECONNECT_DELAYS_MS.length ? 'offline' : 'reconnecting';
}

export interface TradingHistoryRefreshPlan {
  readonly refreshMetadata: boolean;
  readonly refreshRecords: boolean;
}

export function planTradingHistoryRefresh(input: {
  readonly event: TradingHistoryEventParseResult;
  readonly currentResource: string;
}): TradingHistoryRefreshPlan {
  if (input.event.kind !== 'updated') {
    return {
      refreshMetadata: false,
      refreshRecords: false,
    };
  }
  return {
    refreshMetadata: true,
    refreshRecords: input.event.resources.includes(input.currentResource),
  };
}
