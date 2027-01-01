import type { MarketSource } from './market-source';
import { createMarketFavoritesCookie, readMarketFavorites } from './favorites-cookie';
import type { ScreenerPreferences, ScreenerPreset } from './model';

const PREFERENCES_KEY = 'coinzilla_market_screener_preferences_v1';
const PRESETS_KEY = 'coinzilla_market_screener_presets_v1';

export interface ScreenerPreferencesStore {
  readPreferences(): ScreenerPreferences;
  writePreferences(preferences: ScreenerPreferences): void;
  readPresets(): readonly ScreenerPreset[];
  writePresets(presets: readonly ScreenerPreset[]): void;
  readFavorites(source: MarketSource): readonly string[];
  writeFavorites(source: MarketSource, symbols: readonly string[]): void;
}

function readStorage<T>({ document, key, fallback }: {
  readonly document: Document;
  readonly key: string;
  readonly fallback: T;
}): T {
  try {
    const raw = document.defaultView?.localStorage.getItem(key);
    return raw ? JSON.parse(raw) as T : fallback;
  } catch {
    return fallback;
  }
}

function writeStorage({ document, key, value }: {
  readonly document: Document;
  readonly key: string;
  readonly value: unknown;
}): void {
  try {
    document.defaultView?.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Browser storage is optional; keep the current session usable.
  }
}

/** Browser-only adapter for the Market Screener's local preferences. */
export function createBrowserScreenerPreferences({ document }: {
  readonly document: Document;
}): ScreenerPreferencesStore {
  return {
    readPreferences: () => readStorage({
      document,
      key: PREFERENCES_KEY,
      fallback: { labels: [], marketLabels: {} },
    }),
    writePreferences: (preferences) => writeStorage({
      document,
      key: PREFERENCES_KEY,
      value: preferences,
    }),
    readPresets: () => readStorage({
      document,
      key: PRESETS_KEY,
      fallback: [],
    }),
    writePresets: (presets) => writeStorage({
      document,
      key: PRESETS_KEY,
      value: presets,
    }),
    readFavorites: (source) => readMarketFavorites(document.cookie, source),
    writeFavorites: (source, symbols) => {
      const secure = document.location?.protocol === 'https:';
      document.cookie = createMarketFavoritesCookie(source, symbols, secure);
    },
  };
}
