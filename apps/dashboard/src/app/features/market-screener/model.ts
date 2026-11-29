export type MarketMovementFilter = 'all' | 'positive' | 'negative';
export type MarketMovementWindow = 'change5m' | 'change1h' | 'change4h' | 'change24h';

export interface MarketLabel {
  readonly id: string;
  readonly name: string;
  readonly color: string;
}

export interface ScreenerPreferences {
  readonly labels: readonly MarketLabel[];
  readonly marketLabels: Readonly<Record<string, readonly string[]>>;
}

export interface ScreenerPreset {
  readonly name: string;
  readonly searchQuery: string;
  readonly favoritesOnly: boolean;
  readonly movementFilter: MarketMovementFilter;
  readonly movementWindow: MarketMovementWindow;
  readonly selectedLabels: readonly string[];
  readonly minPrice: string;
  readonly maxPrice: string;
  readonly minVolume: string;
  readonly maxVolume: string;
  readonly minChange: string;
  readonly maxChange: string;
}

export interface FilterableMarketRow {
  readonly symbol: string;
  readonly base: string | null;
  readonly quote: string | null;
  readonly lastPrice: string | null;
  readonly quoteVol: string | null;
  readonly change5m: string | null;
  readonly change1h: string | null;
  readonly change4h: string | null;
  readonly change24h: string | null;
}

export interface MarketFilterInput<TMarket extends FilterableMarketRow> {
  readonly markets: readonly TMarket[];
  readonly searchQuery: string;
  readonly favorites: ReadonlySet<string>;
  readonly favoritesOnly: boolean;
  readonly selectedLabels: ReadonlySet<string>;
  readonly marketLabels: Readonly<Record<string, readonly string[]>>;
  readonly movementFilter: MarketMovementFilter;
  readonly movementWindow: MarketMovementWindow;
  readonly minChange: string;
  readonly maxChange: string;
  readonly minPrice: string;
  readonly maxPrice: string;
  readonly minVolume: string;
  readonly maxVolume: string;
}

function numericValue(value: string | null): number | null {
  if (value === null || value.trim() === '') {
    return null;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function withinRange(value: string | null, minimum: string, maximum: string): boolean {
  if (!minimum && !maximum) {
    return true;
  }
  const numeric = numericValue(value);
  if (numeric === null) {
    return false;
  }
  return (!minimum || numeric >= Number(minimum)) && (!maximum || numeric <= Number(maximum));
}

/**
 * Applies Dashboard-only market discovery filters without changing source rows.
 * Financial values remain strings; numeric conversion is limited to user-entered
 * display filters and never produces trading or accounting decisions.
 */
export function filterMarketRows<TMarket extends FilterableMarketRow>(
  input: MarketFilterInput<TMarket>,
): TMarket[] {
  const query = input.searchQuery.trim().toUpperCase();
  const filtered = input.markets.filter((market) => {
    const matchesQuery = !query || market.symbol.includes(query)
      || (market.base ?? '').includes(query)
      || (market.quote ?? '').includes(query);
    const matchesFavorites = !input.favoritesOnly || input.favorites.has(market.symbol);
    const assigned = input.marketLabels[market.symbol] ?? [];
    const matchesLabels = input.selectedLabels.size === 0
      || [...input.selectedLabels].every((labelId) => assigned.includes(labelId));
    const movement = market[input.movementWindow];
    const matchesMovement = input.movementFilter === 'all' || (movement !== null
      && (input.movementFilter === 'negative' ? movement.startsWith('-') : !movement.startsWith('-')));
    return matchesQuery && matchesFavorites && matchesLabels && matchesMovement
      && withinRange(movement, input.minChange, input.maxChange)
      && withinRange(market.lastPrice, input.minPrice, input.maxPrice)
      && withinRange(market.quoteVol, input.minVolume, input.maxVolume);
  });

  return filtered.sort((left, right) =>
    Number(input.favorites.has(right.symbol)) - Number(input.favorites.has(left.symbol)),
  );
}
