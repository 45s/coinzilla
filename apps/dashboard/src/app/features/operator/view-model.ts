export interface OperatorMarketRow {
  readonly symbol: string;
  readonly enabled: boolean;
  readonly operatorBuysPaused: boolean;
  readonly readiness: string;
  readonly blockers: readonly string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Maps the authoritative API resource into immutable presentation rows. */
export function readOperatorMarkets(value: unknown): readonly OperatorMarketRow[] {
  if (!isRecord(value) || !Array.isArray(value['markets'])) {
    return [];
  }

  return value['markets'].flatMap((item) => {
    if (!isRecord(item) || typeof item['symbol'] !== 'string' || typeof item['enabled'] !== 'boolean') {
      return [];
    }

    return [{
      symbol: item['symbol'],
      enabled: item['enabled'],
      operatorBuysPaused: item['operatorBuysPaused'] === true,
      readiness: typeof item['readiness'] === 'string' ? item['readiness'] : 'UNKNOWN',
      blockers: Array.isArray(item['blockers'])
        ? item['blockers'].filter((blocker): blocker is string => typeof blocker === 'string')
        : [],
    }];
  });
}
