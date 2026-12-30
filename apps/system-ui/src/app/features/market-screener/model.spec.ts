import { describe, expect, it } from 'vitest';

import {
  filterMarketRows,
  prepareMarketLabel,
  removeMarketLabel,
  toggleMarketLabelAssignment,
  createScreenerPreset,
  upsertScreenerPreset,
  applyScreenerPreset,
  countActiveScreenerFilters,
  createMarketLabelId,
  reconcileMarketMovementFilter,
} from './model';

const markets = [
  { symbol: 'BTCUSDT', base: 'BTC', quote: 'USDT', change5m: null, change1h: null, change4h: null, change24h: '2.5', lastPrice: '65000', quoteVol: '1000' },
  { symbol: 'ETHUSDT', base: 'ETH', quote: 'USDT', change5m: null, change1h: null, change4h: null, change24h: '-1.5', lastPrice: '3000', quoteVol: '500' },
  { symbol: 'ADAUSDT', base: 'ADA', quote: 'USDT', change5m: null, change1h: null, change4h: null, change24h: null, lastPrice: null, quoteVol: '100' },
];

const defaults = {
  markets,
  searchQuery: '',
  favorites: new Set(['ETHUSDT']),
  favoritesOnly: false,
  selectedLabels: new Set<string>(),
  marketLabels: {},
  movementFilter: 'all' as const,
  movementWindow: 'change24h' as const,
  minChange: '',
  maxChange: '',
  minPrice: '',
  maxPrice: '',
  minVolume: '',
  maxVolume: '',
};

describe('filterMarketRows', () => {
  it('matches case-insensitive symbol, base and quote searches and prioritizes favourites', () => {
    expect(filterMarketRows({ ...defaults, searchQuery: 'eth' }), 'Search must match base assets and keep favorite ordering.').toEqual([markets[1]]);
    expect(filterMarketRows({ ...defaults, searchQuery: 'usdt' }).map((market) => market.symbol), 'Quote-asset search must match all rows sharing the quote.').toEqual(['ETHUSDT', 'BTCUSDT', 'ADAUSDT']);
  });

  it('applies favorite and all-selected-label filters without mutating source rows', () => {
    const result = filterMarketRows({
      ...defaults,
      favoritesOnly: true,
      selectedLabels: new Set(['watch', 'high-volume']),
      marketLabels: {
        BTCUSDT: ['watch', 'high-volume'],
        ETHUSDT: ['watch'],
      },
    });
    expect(result, 'Every selected label must be assigned and favorites-only must remain restrictive.').toEqual([]);
    expect(markets.map((market) => market.symbol), 'Filtering must not mutate the source market collection.').toEqual(['BTCUSDT', 'ETHUSDT', 'ADAUSDT']);
  });

  it('combines movement direction and inclusive numeric ranges', () => {
    expect(filterMarketRows({
      ...defaults,
      movementFilter: 'negative',
      minChange: '-2',
      maxChange: '-1',
      minPrice: '2000',
      maxPrice: '4000',
      minVolume: '400',
      maxVolume: '600',
    }), 'All movement and numeric ranges must be applied inclusively to the same market.').toEqual([markets[1]]);
  });

  it('excludes missing values when a corresponding numeric range is active', () => {
    expect(filterMarketRows({
      ...defaults,
      minPrice: '1',
    }).map((market) => market.symbol), 'A market with no price cannot satisfy an active price range.').toEqual(['ETHUSDT', 'BTCUSDT']);
    expect(filterMarketRows({
      ...defaults,
      movementFilter: 'positive',
    }), 'Missing movement values must not be classified as positive.').toEqual([markets[0]]);
  });
});

describe('market labels and screener presets', () => {
  it('normalizes label names and rejects empty or duplicate names', () => {
    expect(prepareMarketLabel({
      name: '  Momentum  ',
      color: '#4f9de8',
      existingLabels: [],
    }), 'A non-empty label name must be trimmed and limited to the feature label contract.').toEqual({
      name: 'Momentum',
      color: '#4f9de8',
    });
    expect(prepareMarketLabel({
      name: 'momentum',
      color: '#ffffff',
      existingLabels: [{ id: 'label-1', name: 'Momentum', color: '#4f9de8' }],
    }), 'Label names must be unique without case sensitivity.').toBeNull();
    expect(prepareMarketLabel({
      name: '   ',
      color: '#ffffff',
      existingLabels: [],
    }), 'An empty label name must not create a label.').toBeNull();
  });

  it('removes a label from definitions, market assignments and active filters together', () => {
    expect(removeMarketLabel({
      labelId: 'watch',
      labels: [
        { id: 'watch', name: 'Watch', color: '#fff' },
        { id: 'momentum', name: 'Momentum', color: '#000' },
      ],
      marketLabels: {
        BTCUSDT: ['watch', 'momentum'],
        ETHUSDT: ['watch'],
      },
      selectedLabels: new Set(['watch', 'momentum']),
    }), 'Removing a label must remove every reference while preserving unrelated labels.').toEqual({
      labels: [{ id: 'momentum', name: 'Momentum', color: '#000' }],
      marketLabels: { BTCUSDT: ['momentum'] },
      selectedLabels: new Set(['momentum']),
    });
  });

  it('adds market label assignments idempotently and removes empty assignment entries', () => {
    const assigned = toggleMarketLabelAssignment({
      symbol: 'BTCUSDT',
      labelId: 'watch',
      checked: true,
      marketLabels: { BTCUSDT: ['watch'] },
    });
    expect(assigned, 'Checking an existing assignment must not create duplicates.').toEqual({ BTCUSDT: ['watch'] });
    expect(toggleMarketLabelAssignment({
      symbol: 'BTCUSDT',
      labelId: 'watch',
      checked: false,
      marketLabels: assigned,
    }), 'Unchecking the final assignment must remove its empty market key.').toEqual({});
  });

  it('creates, replaces and reapplies named filter presets', () => {
    const preset = createScreenerPreset({
      name: '  Momentum  ',
      filters: {
        searchQuery: 'BTC',
        favoritesOnly: true,
        movementFilter: 'positive',
        movementWindow: 'change1h',
        selectedLabels: ['watch'],
        minPrice: '10',
        maxPrice: '',
        minVolume: '',
        maxVolume: '500',
        minChange: '1',
        maxChange: '',
      },
    });
    expect(preset, 'A valid named preset must retain the complete filter selection.').toMatchObject({
      name: 'Momentum',
      searchQuery: 'BTC',
      favoritesOnly: true,
      movementFilter: 'positive',
      movementWindow: 'change1h',
      selectedLabels: ['watch'],
      minPrice: '10',
      maxVolume: '500',
    });
    expect(createScreenerPreset({
      name: ' ',
      filters: preset!,
    }), 'An unnamed filter preset must not be saved.').toBeNull();
    const updated = upsertScreenerPreset({
      presets: [preset!, { ...preset!, name: 'Other' }],
      preset: { ...preset!, searchQuery: 'ETH' },
    });
    expect(updated, 'Saving an existing preset name must replace rather than duplicate it.').toHaveLength(2);
    expect(updated.find((item) => item.name === 'Momentum')?.searchQuery, 'Preset replacement must retain the newly saved filters.').toBe('ETH');
    expect(applyScreenerPreset({ preset: updated.find((item) => item.name === 'Momentum')! }), 'Loading a preset must restore all of its filter values.').toEqual({
      searchQuery: 'ETH',
      favoritesOnly: true,
      movementFilter: 'positive',
      movementWindow: 'change1h',
      selectedLabels: ['watch'],
      minPrice: '10',
      maxPrice: '',
      minVolume: '',
      maxVolume: '500',
      minChange: '1',
      maxChange: '',
    });
  });
});

describe('Market Screener filter policies', () => {
  it('counts each active filter category once and includes each selected label', () => {
    expect(countActiveScreenerFilters({
      selectedLabelCount: 2,
      searchQuery: ' BTC ',
      favoritesOnly: true,
      movementFilter: 'negative',
      minPrice: '',
      maxPrice: '10',
      minVolume: '1',
      maxVolume: '',
      minChange: '',
      maxChange: '',
    })).toBe(7);

    expect(countActiveScreenerFilters({
      selectedLabelCount: 0,
      searchQuery: '   ',
      favoritesOnly: false,
      movementFilter: 'all',
      minPrice: '',
      maxPrice: '',
      minVolume: '',
      maxVolume: '',
      minChange: '',
      maxChange: '',
    })).toBe(0);
  });

  it('resets a movement direction only when the selected window has no observations', () => {
    const markets = [
      { change5m: '0.5', change1h: null, change4h: null, change24h: null },
      { change5m: null, change1h: null, change4h: null, change24h: null },
    ];

    expect(reconcileMarketMovementFilter({
      currentFilter: 'positive',
      movementWindow: 'change1h',
      markets,
    })).toBe('all');
    expect(reconcileMarketMovementFilter({
      currentFilter: 'negative',
      movementWindow: 'change5m',
      markets,
    })).toBe('negative');
    expect(reconcileMarketMovementFilter({
      currentFilter: 'all',
      movementWindow: 'change24h',
      markets: [],
    })).toBe('all');
  });
});

describe('createMarketLabelId', () => {
  it('creates a stable slugged label identity from the supplied timestamp and name', () => {
    expect(createMarketLabelId({
      name: 'Watch List / Recovery',
      timestamp: 1234,
    })).toBe('label-1234-watch-list-recovery');
  });
});


describe('market sorting', () => {
  it('sorts 24-hour price change in both directions and keeps missing values last', () => {
    const descending = filterMarketRows({
      ...defaults,
      sortBy: 'change24h-desc',
    });
    expect(descending.map((market) => market.symbol), 'Highest 24-hour percentage gain must appear first and missing change values must remain last.')
      .toEqual(['BTCUSDT', 'ETHUSDT', 'ADAUSDT']);

    const ascending = filterMarketRows({
      ...defaults,
      sortBy: 'change24h-asc',
    });
    expect(ascending.map((market) => market.symbol), 'Largest 24-hour percentage loss must appear first and missing change values must remain last.')
      .toEqual(['ETHUSDT', 'BTCUSDT', 'ADAUSDT']);
  });

  it('sorts last price and quote volume while preserving favorites-first as the default', () => {
    expect(filterMarketRows({
      ...defaults,
      sortBy: 'price-desc',
    }).map((market) => market.symbol), 'Highest last price must be first, with an unavailable price last.')
      .toEqual(['BTCUSDT', 'ETHUSDT', 'ADAUSDT']);
    expect(filterMarketRows({
      ...defaults,
      sortBy: 'volume-asc',
    }).map((market) => market.symbol), 'Lowest quote volume must be first.')
      .toEqual(['ADAUSDT', 'ETHUSDT', 'BTCUSDT']);
    expect(filterMarketRows(defaults).map((market) => market.symbol), 'Default sorting must continue prioritizing favorites.')
      .toEqual(['ETHUSDT', 'BTCUSDT', 'ADAUSDT']);
  });

  it('combines sorting with existing filters without mutating the source market list', () => {
    const result = filterMarketRows({
      ...defaults,
      searchQuery: 'usdt',
      movementFilter: 'all',
      sortBy: 'volume-desc',
    });
    expect(result.map((market) => market.symbol), 'Sorting must apply after the existing search filter.')
      .toEqual(['BTCUSDT', 'ETHUSDT', 'ADAUSDT']);
    expect(markets.map((market) => market.symbol), 'Sorting must never reorder the API-owned source array.')
      .toEqual(['BTCUSDT', 'ETHUSDT', 'ADAUSDT']);
  });

  it('sorts price and volume in both directions, places invalid values last, and breaks ties by symbol', () => {
    const variedMarkets = [
      { ...markets[0], symbol: 'ZBTCUSDT', lastPrice: '10', quoteVol: '100', change24h: '1' },
      { ...markets[1], symbol: 'AETHUSDT', lastPrice: '10', quoteVol: '100', change24h: '1' },
      { ...markets[2], symbol: 'MADAUSDT', lastPrice: 'invalid', quoteVol: 'Infinity', change24h: 'NaN' },
      { ...markets[0], symbol: 'BBTCUSDT', lastPrice: '20', quoteVol: '200', change24h: '2' },
    ];
    const input = { ...defaults, markets: variedMarkets };
    expect(filterMarketRows({ ...input, sortBy: 'price-asc' }).map((market) => market.symbol),
      'Ascending last-price sorting must be numeric, alphabetically deterministic on ties, and put invalid prices last.')
      .toEqual(['AETHUSDT', 'ZBTCUSDT', 'BBTCUSDT', 'MADAUSDT']);
    expect(filterMarketRows({ ...input, sortBy: 'volume-desc' }).map((market) => market.symbol),
      'Descending volume sorting must place larger finite values first and invalid values last.')
      .toEqual(['BBTCUSDT', 'AETHUSDT', 'ZBTCUSDT', 'MADAUSDT']);
    expect(filterMarketRows({ ...input, sortBy: 'change24h-desc' }).map((market) => market.symbol),
      'Descending change sorting must place invalid numeric strings last regardless of direction.')
      .toEqual(['BBTCUSDT', 'AETHUSDT', 'ZBTCUSDT', 'MADAUSDT']);
    expect(variedMarkets.map((market) => market.symbol),
      'Sorting must leave the original source collection order untouched.')
      .toEqual(['ZBTCUSDT', 'AETHUSDT', 'MADAUSDT', 'BBTCUSDT']);
  });

});
