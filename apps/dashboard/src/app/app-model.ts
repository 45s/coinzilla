import type { TradingHistoryResource } from './features/trading-history/contracts';
import { isHarvesterDependentPage } from './harvester-availability';

export type DashboardPage =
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

export type DashboardSection =
  | 'overview' | 'bots' | 'markets' | 'trading' | 'orders' | 'history' | 'ledger' | 'github' | 'scenario-runner' | 'youtube-manager';
export type DashboardTheme = 'light' | 'dark';

export interface DashboardThemeStorageReader { getItem(key: string): string | null; }

export const DASHBOARD_THEME_STORAGE_KEY = 'coinzilla.dashboard.theme';
export const DASHBOARD_THEMES: readonly { readonly value: DashboardTheme; readonly label: string }[] = [
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
];

export const DASHBOARD_NAVIGATION_ITEMS = [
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
  readonly label: string; readonly icon: string; readonly section: DashboardSection; readonly page: DashboardPage;
}[];

export interface DashboardSectionNavigationItem {
  readonly label: string; readonly page: DashboardPage | null; readonly enabled: boolean;
}
export interface DashboardSecondaryNavigationItem { readonly label: string; readonly page: DashboardPage; }

export function isDashboardTheme(value: string): value is DashboardTheme {
  return DASHBOARD_THEMES.some((theme) => theme.value === value);
}
export function readSavedDashboardTheme(storage: DashboardThemeStorageReader | null | undefined): DashboardTheme {
  if (!storage) return 'light';
  try {
    const saved = storage.getItem(DASHBOARD_THEME_STORAGE_KEY);
    return saved !== null && isDashboardTheme(saved) ? saved : 'light';
  } catch { return 'light'; }
}

export function getDashboardSectionNavigationItems(
  section: DashboardSection, _harvesterAvailable = true,
): readonly DashboardSectionNavigationItem[] {
  if (section === 'bots') return [
    { label: 'Operators', page: 'operator', enabled: true },
    { label: 'Orders', page: 'orders', enabled: true },
    { label: 'Positions', page: null, enabled: false },
    { label: 'Portfolio', page: 'bots', enabled: true },
  ];
  return [];
}

export function getDashboardSecondaryNavigationItems(input: {
  readonly section: DashboardSection; readonly page: DashboardPage; readonly harvesterAvailable?: boolean;
}): readonly DashboardSecondaryNavigationItem[] {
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

export function getDashboardActiveLabel(input: { readonly section: DashboardSection; readonly page: DashboardPage }): string {
  const secondary = getDashboardSecondaryNavigationItems(input).find((item) => item.page === input.page);
  if (secondary) return secondary.label;
  const primary = DASHBOARD_NAVIGATION_ITEMS.find((item) => item.page === input.page);
  if (primary) return primary.label;
  const botTab = getDashboardSectionNavigationItems(input.section).find((item) => item.page === input.page);
  return botTab?.label ?? 'Overview';
}

export function getDashboardHistoryResource(page: DashboardPage): TradingHistoryResource | null {
  if (page === 'youtube-manager') return null
  return page === 'overview' || page === 'operator' || page === 'bots' || page === 'markets'
    || page === 'exchanges' || page === 'open-orders' || page === 'github-prs'
    || page === 'scenario-runner' || page === 'ledger' || page === 'trading' ? 'orders' : page;
}

export function selectDashboardSection(section: DashboardSection): { readonly section: DashboardSection; readonly page: DashboardPage } {
  const pageBySection: Record<DashboardSection, DashboardPage> = {
    overview: 'overview', bots: 'bots', markets: 'markets', orders: 'orders', history: 'fills',
    trading: 'trading', ledger: 'ledger', github: 'github-prs', 'scenario-runner': 'scenario-runner', 'youtube-manager': 'youtube-manager',
  };
  return { section, page: pageBySection[section] };
}

export function isDashboardPrimaryTabActive(input: {
  readonly section: DashboardSection; readonly page: DashboardPage; readonly item: DashboardSectionNavigationItem;
}): boolean {
  return input.item.page === input.page;
}


/** Stable canonical URL for a top-level workspace. */
export function getDashboardSectionUrl(section: DashboardSection): string {
  const urls: Record<DashboardSection, string> = {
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
export function getDashboardPageUrl(section: DashboardSection, page: DashboardPage): string {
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
  return getDashboardSectionUrl(section);
}
