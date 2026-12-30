import { describe, expect, it } from 'vitest';

import { createBrowserScreenerPreferences } from './preferences-storage';

function createDocument(): { document: Document; values: Map<string, string> } {
  const values = new Map<string, string>();
  const document = {
    cookie: '',
    location: { protocol: 'https:' },
    defaultView: {
      localStorage: {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => values.set(key, value),
      },
    },
  } as unknown as Document;
  return { document, values };
}

describe('browser screener preferences adapter', () => {
  it('persists preferences and presets using browser storage', () => {
    const { document } = createDocument();
    const store = createBrowserScreenerPreferences({ document });
    const preferences = {
      labels: [{ id: 'watch', name: 'Watch', color: '#fff' }],
      marketLabels: { BTCUSDT: ['watch'] },
    };
    const presets = [{
      name: 'Momentum',
      searchQuery: 'BTC',
      favoritesOnly: true,
      movementFilter: 'positive' as const,
      movementWindow: 'change1h' as const,
      selectedLabels: ['watch'],
      minPrice: '10',
      maxPrice: '',
      minVolume: '',
      maxVolume: '',
      minChange: '1',
      maxChange: '',
    }];

    store.writePreferences(preferences);
    store.writePresets(presets);
    expect(store.readPreferences(), 'Saved label preferences must round-trip through browser storage.').toEqual(preferences);
    expect(store.readPresets(), 'Saved filter presets must round-trip through browser storage.').toEqual(presets);
  });

  it('reads and writes validated favorites through the source-scoped cookie', () => {
    const { document } = createDocument();
    const store = createBrowserScreenerPreferences({ document });
    store.writeFavorites('bitunix-futures', ['BTCUSDT', 'invalid symbol']);
    expect(store.readFavorites('bitunix-futures'), 'Favorite persistence must retain only valid market symbols.').toEqual(['BTCUSDT']);
    expect(document.cookie, 'HTTPS favorite cookies must include the Secure attribute.').toContain('Secure');
  });

  it('keeps the feature usable when browser storage is unavailable', () => {
    const document = {
      cookie: '',
      location: { protocol: 'http:' },
      defaultView: null,
    } as unknown as Document;
    const store = createBrowserScreenerPreferences({ document });
    expect(store.readPreferences(), 'Unavailable storage must return safe empty preferences.').toEqual({ labels: [], marketLabels: {} });
    expect(store.readPresets(), 'Unavailable storage must return an empty preset list.').toEqual([]);
    expect(() => store.writePreferences({ labels: [], marketLabels: {} }), 'Unavailable storage must not break the current Dashboard session.').not.toThrow();
  });
});
