import type { TradingHistoryResource } from './features/trading-history/contracts';
import { isHarvesterDependentPage } from './harvester-availability';

export type SystemUiPage =
  | 'ledger'
  | 'overview'
  | 'operator'
  | 'bots'
  | 'markets'
  | 'trading'
  | 'exchanges'
  | 'open-orders'
  | 'github-prs'
  | 'scenario-runner'
  | 'youtube-manager'
  | TradingHistoryResource;

export type SystemUiSection =
  | 'overview' | 'bots' | 'markets' | 'trading' | 'orders' | 'history' | 'ledger' | 'github' | 'scenario-runner' | 'youtube-manager';
export type SystemUiTheme = 'light' | 'dark';

export interface SystemUiThemeStorageReader { getItem(key: string): string | null; }

export const SYSTEM_UI_THEME_STORAGE_KEY = 'coinzilla.dashboard.theme';
export const SYSTEM_UI_THEMES: readonly { readonly value: SystemUiTheme; readonly label: string }[] = [
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
];

export const SYSTEM_UI_NAVIGATION_ITEMS = [
  { label: 'Overview', icon: '◫', section: 'overview', page: 'overview' },
  { label: 'Bots', icon: '◉', section: 'bots', page: 'bots' },
  { label: 'Markets', icon: '◈', section: 'markets', page: 'markets' },
  { label: 'Trading', icon: '⇧', section: 'trading', page: 'trading' },
  { label: 'Orders', icon: '⇄', section: 'orders', page: 'orders' },
  { label: 'History', icon: '◷', section: 'history', page: 'fills' },
  { label: 'Ledger', icon: '▤', section: 'ledger', page: 'ledger' },
  { label: 'GitHub', icon: 'github', section: 'github', page: 'github-prs' },
  { label: 'Scenario Runner', icon: '▶', section: 'scenario-runner', page: 'scenario-runner' },
  { label: 'YouTube Manager', icon: 'YT', section: 'youtube-manager', page: 'youtube-manager' },
] as const satisfies readonly {
  readonly label: string; readonly icon: string; readonly section: SystemUiSection; readonly page: SystemUiPage;
}[];

export interface SystemUiSectionNavigationItem {
  readonly label: string; readonly page: SystemUiPage | null; readonly enabled: boolean;
}
export interface SystemUiSecondaryNavigationItem { readonly label: string; readonly page: SystemUiPage; }

export function isSystemUiTheme(value: string): value is SystemUiTheme {
  return SYSTEM_UI_THEMES.some((theme) => theme.value === value);
}
export function readSavedSystemUiTheme(storage: SystemUiThemeStorageReader | null | undefined): SystemUiTheme {
  if (!storage) return 'light';
  try {
    const saved = storage.getItem(SYSTEM_UI_THEME_STORAGE_KEY);
    return saved !== null && isSystemUiTheme(saved) ? saved : 'light';
  } catch { return 'light'; }
}

export function getSystemUiSectionNavigationItems(
  section: SystemUiSection, _harvesterAvailable = true,
): readonly SystemUiSectionNavigationItem[] {
  if (section === 'bots') return [
    { label: 'Operators', page: 'operator', enabled: true },
    { label: 'Orders', page: 'orders', enabled: true },
    { label: 'Positions', page: null, enabled: false },
    { label: 'Portfolio', page: 'bots', enabled: true },
  ];
  return [];
}

export function getSystemUiSecondaryNavigationItems(input: {
  readonly section: SystemUiSection; readonly page: SystemUiPage; readonly harvesterAvailable?: boolean;
}): readonly SystemUiSecondaryNavigationItem[] {
  if (input.harvesterAvailable === false && isHarvesterDependentPage(input.page)) return [];
  if (input.section === 'orders'
    && (input.page === 'orders' || input.page === 'open-orders' || input.page === 'exchanges')) {
    return [
      { label: 'Orders', page: 'orders' },
      { label: 'Open Orders', page: 'open-orders' },
      { label: 'Exchanges', page: 'exchanges' },
    ];
  }
  if (input.section === 'history' && (input.page === 'fills' || input.page === 'commissions')) {
    return [{ label: 'Fills', page: 'fills' }, { label: 'Commissions', page: 'commissions' }];
  }
  return [];
}

export function getSystemUiActiveLabel(input: { readonly section: SystemUiSection; readonly page: SystemUiPage }): string {
  const secondary = getSystemUiSecondaryNavigationItems(input).find((item) => item.page === input.page);
  if (secondary) return secondary.label;
  const primary = SYSTEM_UI_NAVIGATION_ITEMS.find((item) => item.page === input.page);
  if (primary) return primary.label;
  const botTab = getSystemUiSectionNavigationItems(input.section).find((item) => item.page === input.page);
  return botTab?.label ?? 'Overview';
}

export function getSystemUiHistoryResource(page: SystemUiPage): TradingHistoryResource | null {
  if (page === 'youtube-manager') return null
  return page === 'overview' || page === 'operator' || page === 'bots' || page === 'markets'
    || page === 'exchanges' || page === 'open-orders' || page === 'github-prs'
    || page === 'scenario-runner' || page === 'ledger' || page === 'trading' ? 'orders' : page;
}

export function selectSystemUiSection(section: SystemUiSection): { readonly section: SystemUiSection; readonly page: SystemUiPage } {
  const pageBySection: Record<SystemUiSection, SystemUiPage> = {
    overview: 'overview', bots: 'bots', markets: 'markets', orders: 'orders', history: 'fills',
    trading: 'trading', ledger: 'ledger', github: 'github-prs', 'scenario-runner': 'scenario-runner', 'youtube-manager': 'youtube-manager',
  };
  return { section, page: pageBySection[section] };
}

export function isSystemUiPrimaryTabActive(input: {
  readonly section: SystemUiSection; readonly page: SystemUiPage; readonly item: SystemUiSectionNavigationItem;
}): boolean {
  return input.item.page === input.page;
}


/** Stable canonical URL for a top-level workspace. */
export function getSystemUiSectionUrl(section: SystemUiSection): string {
  const urls: Record<SystemUiSection, string> = {
    overview: '/overview',
    bots: '/bots',
    markets: '/markets',
    trading: '/trading-console',
    orders: '/orders',
    history: '/history/fills',
    ledger: '/ledger',
    github: '/github',
    'scenario-runner': '/scenario-runner',
    'youtube-manager': '/youtube-manager',
  };
  return urls[section];
}

/** Stable URL for a page, taking its parent workspace into account. */
export function getSystemUiPageUrl(section: SystemUiSection, page: SystemUiPage): string {
  if (section === 'bots') {
    if (page === 'operator') return '/bots/operators';
    if (page === 'orders') return '/bots/orders';
    if (page === 'bots') return '/bots';
  }
  if (section === 'orders') {
    if (page === 'open-orders') return '/orders/open';
    if (page === 'exchanges') return '/orders/exchanges';
    if (page === 'orders') return '/orders';
  }
  if (section === 'history') {
    if (page === 'commissions') return '/history/commissions';
    if (page === 'fills') return '/history/fills';
  }
  return getSystemUiSectionUrl(section);
}
