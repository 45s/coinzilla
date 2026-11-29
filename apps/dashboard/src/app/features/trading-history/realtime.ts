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
