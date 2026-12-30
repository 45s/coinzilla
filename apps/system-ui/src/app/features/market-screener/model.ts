export type MarketMovementFilter = 'all' | 'positive' | 'negative';
export type MarketSortOption = 'favorites' | 'change24h-desc' | 'change24h-asc' | 'price-desc' | 'price-asc' | 'volume-desc' | 'volume-asc';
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

export type ScreenerFilters = Omit<ScreenerPreset, 'name'>;

export interface RemovedMarketLabelState {
  readonly labels: readonly MarketLabel[];
  readonly marketLabels: Readonly<Record<string, readonly string[]>>;
  readonly selectedLabels: ReadonlySet<string>;
}

export function prepareMarketLabel(input: {
  readonly name: string;
  readonly color: string;
  readonly existingLabels: readonly MarketLabel[];
}): { readonly name: string; readonly color: string } | null {
  const name = input.name.trim().slice(0, 24);
  if (!name || input.existingLabels.some((label) => label.name.toLowerCase() === name.toLowerCase())) {
    return null;
  }
  return { name, color: input.color };
}

export function removeMarketLabel(input: {
  readonly labelId: string;
  readonly labels: readonly MarketLabel[];
  readonly marketLabels: Readonly<Record<string, readonly string[]>>;
  readonly selectedLabels: ReadonlySet<string>;
}): RemovedMarketLabelState {
  const marketLabels: Record<string, readonly string[]> = {};
  for (const [symbol, ids] of Object.entries(input.marketLabels)) {
    const remaining = ids.filter((id) => id !== input.labelId);
    if (remaining.length > 0) {
      marketLabels[symbol] = remaining;
    }
  }
  const selectedLabels = new Set(input.selectedLabels);
  selectedLabels.delete(input.labelId);
  return {
    labels: input.labels.filter((label) => label.id !== input.labelId),
    marketLabels,
    selectedLabels,
  };
}

export function toggleMarketLabelAssignment(input: {
  readonly symbol: string;
  readonly labelId: string;
  readonly checked: boolean;
  readonly marketLabels: Readonly<Record<string, readonly string[]>>;
}): Readonly<Record<string, readonly string[]>> {
  const current = input.marketLabels[input.symbol] ?? [];
  const nextIds = input.checked
    ? [...new Set([...current, input.labelId])]
    : current.filter((id) => id !== input.labelId);
  const next = { ...input.marketLabels };
  if (nextIds.length > 0) {
    next[input.symbol] = nextIds;
  } else {
    delete next[input.symbol];
  }
  return next;
}

export function labelsForMarket(input: {
  readonly symbol: string;
  readonly labels: readonly MarketLabel[];
  readonly marketLabels: Readonly<Record<string, readonly string[]>>;
}): readonly MarketLabel[] {
  const assigned = new Set(input.marketLabels[input.symbol] ?? []);
  return input.labels.filter((label) => assigned.has(label.id));
}

export function createScreenerPreset(input: {
  readonly name: string;
  readonly filters: ScreenerFilters;
}): ScreenerPreset | null {
  const name = input.name.trim().slice(0, 32);
  return name ? { name, ...input.filters } : null;
}

export function upsertScreenerPreset(input: {
  readonly presets: readonly ScreenerPreset[];
  readonly preset: ScreenerPreset;
}): readonly ScreenerPreset[] {
  return [
    ...input.presets.filter((preset) => preset.name !== input.preset.name),
    input.preset,
  ];
}

export function applyScreenerPreset(input: {
  readonly preset: ScreenerPreset;
}): ScreenerFilters {
  return {
    searchQuery: input.preset.searchQuery,
    favoritesOnly: input.preset.favoritesOnly,
    movementFilter: input.preset.movementFilter,
    movementWindow: input.preset.movementWindow,
    selectedLabels: input.preset.selectedLabels,
    minPrice: input.preset.minPrice,
    maxPrice: input.preset.maxPrice,
    minVolume: input.preset.minVolume,
    maxVolume: input.preset.maxVolume,
    minChange: input.preset.minChange,
    maxChange: input.preset.maxChange,
  };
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
  readonly sortBy?: MarketSortOption;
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

  const sortBy = input.sortBy ?? 'favorites';
  return [...filtered].sort((left, right) => {
    const favoriteOrder = Number(input.favorites.has(right.symbol)) - Number(input.favorites.has(left.symbol));
    if (sortBy === 'favorites') {
      return favoriteOrder;
    }

    const field = sortBy.startsWith('change24h') ? 'change24h'
      : sortBy.startsWith('price') ? 'lastPrice' : 'quoteVol';
    const direction = sortBy.endsWith('-asc') ? 1 : -1;
    const leftValue = numericValue(left[field]);
    const rightValue = numericValue(right[field]);

    if (leftValue === null && rightValue !== null) return 1;
    if (leftValue !== null && rightValue === null) return -1;
    if (leftValue !== null && rightValue !== null && leftValue !== rightValue) {
      return (leftValue - rightValue) * direction;
    }
    return left.symbol.localeCompare(right.symbol);
  });
}

export interface CountActiveScreenerFiltersInput {
  readonly selectedLabelCount: number;
  readonly searchQuery: string;
  readonly favoritesOnly: boolean;
  readonly movementFilter: MarketMovementFilter;
  readonly minPrice: string;
  readonly maxPrice: string;
  readonly minVolume: string;
  readonly maxVolume: string;
  readonly minChange: string;
  readonly maxChange: string;
}

export function countActiveScreenerFilters(input: CountActiveScreenerFiltersInput): number {
  let count = Math.max(0, input.selectedLabelCount);
  if (input.searchQuery.trim()) {
    count += 1;
  }
  if (input.favoritesOnly) {
    count += 1;
  }
  if (input.movementFilter !== 'all') {
    count += 1;
  }
  if (input.minPrice || input.maxPrice) {
    count += 1;
  }
  if (input.minVolume || input.maxVolume) {
    count += 1;
  }
  if (input.minChange || input.maxChange) {
    count += 1;
  }
  return count;
}

export function reconcileMarketMovementFilter<TMarket extends Partial<Record<MarketMovementWindow, string | null>>>(input: {
  readonly currentFilter: MarketMovementFilter;
  readonly movementWindow: MarketMovementWindow;
  readonly markets: readonly TMarket[];
}): MarketMovementFilter {
  const hasMovementValues = input.markets.some((market) => {
    const value = market[input.movementWindow];
    return value !== null && value !== undefined;
  });
  return hasMovementValues ? input.currentFilter : 'all';
}

export function createMarketLabelId(input: { readonly name: string; readonly timestamp: number }): string {
  const slug = input.name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  return `label-${input.timestamp}-${slug}`;
}
