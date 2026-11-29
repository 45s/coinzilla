import { describe, expect, it } from 'vitest';

import { filterMarketRows } from './model';

const markets = [
  { symbol: 'BTCUSDT', base: 'BTC', quote: 'USDT', change24h: '2.5', lastPrice: '65000', quoteVol: '1000' },
  { symbol: 'ETHUSDT', base: 'ETH', quote: 'USDT', change24h: '-1.5', lastPrice: '3000', quoteVol: '500' },
  { symbol: 'ADAUSDT', base: 'ADA', quote: 'USDT', change24h: null, lastPrice: null, quoteVol: '100' },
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
    }), 'A market with no price cannot satisfy an active price range.').toEqual([markets[0], markets[1]]);
    expect(filterMarketRows({
      ...defaults,
      movementFilter: 'positive',
    }), 'Missing movement values must not be classified as positive.').toEqual([markets[0]]);
  });
});
