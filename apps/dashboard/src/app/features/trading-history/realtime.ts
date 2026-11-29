export interface TradingHistoryUpdatedEvent {
  readonly resources: readonly string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Parses only the Trading History invalidation event consumed by the Dashboard. */
export function parseTradingHistoryUpdatedEvent({ serializedMessage }: {
  readonly serializedMessage: string;
}): TradingHistoryUpdatedEvent | null {
  try {
    const parsed: unknown = JSON.parse(serializedMessage);
    if (!isRecord(parsed) || parsed['type'] !== 'trading-history.updated') {
      return null;
    }
    const resources = Array.isArray(parsed['resources'])
      ? parsed['resources'].filter((resource): resource is string => typeof resource === 'string')
      : [];
    return { resources };
  } catch {
    return null;
  }
}
