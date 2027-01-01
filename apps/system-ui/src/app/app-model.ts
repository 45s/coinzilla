import type { TradingHistoryResource } from './features/trading-history/contracts';
import { isHarvesterDependentPage } from './harvester-availability';

export type SystemUiPage =
  | 'ledger'
  | 'overview'
  | 'operator'
  | 'bots'
  | 'markets'
  | 'trading'
  | 'trading-demo'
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
  { label: 'Trading', icon: '⇧', section: 'trading', page: 'overview' },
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
  section: SystemUiSection, harvesterAvailable = true,
): readonly SystemUiSectionNavigationItem[] {
  if (section === 'trading' && !harvesterAvailable) return [
    { label: 'Overview', page: 'overview', enabled: true },
  ];
  if (section === 'trading') return [
    { label: 'Overview', page: 'overview', enabled: true },
    { label: 'Bots', page: 'bots', enabled: true },
    { label: 'Markets', page: 'markets', enabled: true },
    { label: 'Trading Console', page: 'trading', enabled: true },
    { label: 'Orders', page: 'orders', enabled: true },
    { label: 'Ledger', page: 'ledger', enabled: true },
  ];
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
  if (input.section === 'trading' && (input.page === 'trading' || input.page === 'trading-demo')) {
    return [{ label: 'Live Trading', page: 'trading' }, { label: 'Demo', page: 'trading-demo' }];
  }
  if (input.section === 'trading' && (input.page === 'bots' || input.page === 'operator')) {
    return [{ label: 'Bots', page: 'bots' }, { label: 'Operators', page: 'operator' }];
  }
  if ((input.section === 'orders' || input.section === 'trading')
    && (input.page === 'orders' || input.page === 'open-orders' || input.page === 'exchanges')) {
    return [
      { label: 'Open Orders', page: 'open-orders' },
      { label: 'Exchanges', page: 'exchanges' },
    ];
  }
  if (input.section === 'trading' && (input.page === 'ledger' || input.page === 'fills' || input.page === 'commissions')) {
    return [{ label: 'Ledger', page: 'ledger' }, { label: 'History', page: 'fills' }];
  }
  if (input.section === 'history' && (input.page === 'fills' || input.page === 'commissions')) {
    return [{ label: 'Fills', page: 'fills' }, { label: 'Commissions', page: 'commissions' }];
  }
  return [];
}

export function getSystemUiTertiaryNavigationItems(page: SystemUiPage): readonly SystemUiSecondaryNavigationItem[] {
  return page === 'fills' || page === 'commissions'
    ? [{ label: 'Fills', page: 'fills' }, { label: 'Commissions', page: 'commissions' }]
    : [];
}

export function isSystemUiSecondaryTabActive(page: SystemUiPage, item: SystemUiSecondaryNavigationItem): boolean {
  return item.label === 'History' ? page === 'fills' || page === 'commissions' : item.page === page;
}

export function getSystemUiActiveLabel(input: { readonly section: SystemUiSection; readonly page: SystemUiPage }): string {
  const secondary = getSystemUiSecondaryNavigationItems(input).find((item) => isSystemUiSecondaryTabActive(input.page, item));
  if (secondary) return secondary.label;
  const sectionItem = getSystemUiSectionNavigationItems(input.section).find((item) => item.page === input.page);
  if (sectionItem) return sectionItem.label;
  const primary = SYSTEM_UI_NAVIGATION_ITEMS.find((item) => item.page === input.page);
  if (primary) return primary.label;
  return 'Overview';
}

export function getSystemUiHistoryResource(page: SystemUiPage): TradingHistoryResource | null {
  if (page === 'youtube-manager') return null;
  return page === 'overview' || page === 'operator' || page === 'bots' || page === 'markets'
    || page === 'exchanges' || page === 'open-orders' || page === 'github-prs'
    || page === 'scenario-runner' || page === 'ledger' || page === 'trading' || page === 'trading-demo' ? 'orders' : page;
}

export function selectSystemUiSection(section: SystemUiSection): { readonly section: SystemUiSection; readonly page: SystemUiPage } {
  const pageBySection: Record<SystemUiSection, SystemUiPage> = {
    overview: 'overview', bots: 'bots', markets: 'markets', orders: 'orders', history: 'fills',
    trading: 'overview', ledger: 'ledger', github: 'github-prs',
    'scenario-runner': 'scenario-runner', 'youtube-manager': 'youtube-manager',
  };
  return { section, page: pageBySection[section] };
}

export function isSystemUiPrimaryTabActive(input: {
  readonly section: SystemUiSection; readonly page: SystemUiPage; readonly item: SystemUiSectionNavigationItem;
}): boolean {
  if (input.item.page === 'bots') return input.page === 'bots' || input.page === 'operator';
  if (input.item.page === 'orders') return input.page === 'orders' || input.page === 'open-orders' || input.page === 'exchanges';
  if (input.item.page === 'ledger') return input.page === 'ledger' || input.page === 'fills' || input.page === 'commissions';
  return input.item.page === input.page;
}

/** Stable canonical URL for a top-level workspace. */
export function getSystemUiSectionUrl(section: SystemUiSection): string {
  const urls: Record<SystemUiSection, string> = {
    overview: '/trading', bots: '/trading/bots', markets: '/trading/markets', trading: '/trading',
    orders: '/trading/orders', history: '/trading/ledger/history/fills', ledger: '/trading/ledger',
    github: '/github', 'scenario-runner': '/scenario-runner', 'youtube-manager': '/youtube-manager',
  };
  return urls[section];
}

/** Stable URL for a page, taking its parent workspace into account. */
export function getSystemUiPageUrl(section: SystemUiSection, page: SystemUiPage): string {
  if (section === 'trading') {
    const urls: Partial<Record<SystemUiPage, string>> = {
      overview: '/trading', bots: '/trading/bots', operator: '/trading/bots/operators', markets: '/trading/markets',
      trading: '/trading/console', 'trading-demo': '/trading/demo', orders: '/trading/orders', 'open-orders': '/trading/orders/open',
      exchanges: '/trading/orders/exchanges', ledger: '/trading/ledger',
      fills: '/trading/ledger/history/fills', commissions: '/trading/ledger/history/commissions',
    };
    return urls[page] ?? '/trading';
  }
  if (section === 'bots') {
    if (page === 'operator') return '/trading/bots/operators';
    if (page === 'orders') return '/trading/orders';
    if (page === 'bots') return '/trading/bots';
  }
  if (section === 'orders') {
    if (page === 'open-orders') return '/trading/orders/open';
    if (page === 'exchanges') return '/trading/orders/exchanges';
    if (page === 'orders') return '/trading/orders';
  }
  if (section === 'history') {
    if (page === 'commissions') return '/trading/ledger/history/commissions';
    if (page === 'fills') return '/trading/ledger/history/fills';
  }
  return getSystemUiSectionUrl(section);
}
