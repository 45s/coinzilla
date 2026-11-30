import type { TradingHistoryResource } from './features/trading-history/contracts';

export type DashboardPage =
  | 'ledger'
  | 'overview'
  | 'operator'
  | 'bots'
  | 'markets'
  | 'exchanges'
  | 'open-orders'
  | 'github-prs'
  | 'scenario-runner'
  | TradingHistoryResource;

export type DashboardSection = 'overview' | 'bots' | 'brokers' | 'github' | 'scenario-runner';
export type DashboardTheme = 'staradmin' | 'current' | 'midnight' | 'light' | 'oled' | 'green' | 'arctic' | 'warm' | 'system';

export interface DashboardThemeStorageReader {
  getItem(key: string): string | null;
}

export const DASHBOARD_THEME_STORAGE_KEY = 'coinzilla.dashboard.theme';

export const DASHBOARD_THEMES: readonly { readonly value: DashboardTheme; readonly label: string }[] = [
  { value: 'staradmin', label: 'StarAdmin · Warm Light' },
  { value: 'current', label: 'Current · Emerald' },
  { value: 'midnight', label: 'Midnight Terminal' },
  { value: 'light', label: 'Clean Light' },
  { value: 'oled', label: 'OLED / Neon' },
  { value: 'green', label: 'Green Terminal' },
  { value: 'arctic', label: 'Arctic' },
  { value: 'warm', label: 'Warm Graphite' },
  { value: 'system', label: 'System' },
];

export const DASHBOARD_NAVIGATION_ITEMS = [
  { label: 'Overview', icon: '◫', section: 'overview', page: 'overview' },
  { label: 'Bots', icon: '◉', section: 'bots', page: 'bots' },
  { label: 'Brokers', icon: '⇄', section: 'brokers', page: 'markets' },
  { label: 'GitHub', icon: '⑂', section: 'github', page: 'github-prs' },
  { label: 'Scenario Runner', icon: '▶', section: 'scenario-runner', page: 'scenario-runner' },
] as const satisfies readonly {
  readonly label: string;
  readonly icon: string;
  readonly section: DashboardSection;
  readonly page: DashboardPage;
}[];

export interface DashboardSectionNavigationItem {
  readonly label: string;
  readonly page: DashboardPage | null;
  readonly enabled: boolean;
}

export interface DashboardSecondaryNavigationItem {
  readonly label: string;
  readonly page: DashboardPage;
}

export function isDashboardTheme(value: string): value is DashboardTheme {
  return DASHBOARD_THEMES.some((theme) => theme.value === value);
}

export function readSavedDashboardTheme(
  storage: DashboardThemeStorageReader | null | undefined,
): DashboardTheme {
  if (!storage) return 'staradmin';
  try {
    const saved = storage.getItem(DASHBOARD_THEME_STORAGE_KEY);
    return saved !== null && isDashboardTheme(saved) ? saved : 'staradmin';
  } catch {
    return 'staradmin';
  }
}

export function getDashboardSectionNavigationItems(
  section: DashboardSection,
): readonly DashboardSectionNavigationItem[] {
  if (section === 'brokers') {
    return [
      { label: 'Markets', page: 'markets', enabled: true },
      { label: 'Orders', page: 'orders', enabled: true },
      { label: 'History', page: 'fills', enabled: true },
      { label: 'Ledger', page: 'ledger', enabled: true },
    ];
  }
  if (section === 'bots') {
    return [
      { label: 'Operators', page: 'operator', enabled: true },
      { label: 'Orders', page: 'orders', enabled: true },
      { label: 'Positions', page: null, enabled: false },
      { label: 'Portfolio', page: 'bots', enabled: true },
    ];
  }
  return [];
}

export function getDashboardSecondaryNavigationItems(input: {
  readonly section: DashboardSection;
  readonly page: DashboardPage;
}): readonly DashboardSecondaryNavigationItem[] {
  if (input.section !== 'brokers') return [];

  if (input.page === 'orders' || input.page === 'open-orders' || input.page === 'exchanges') {
    return [
      { label: 'Orders', page: 'orders' },
      { label: 'Open Orders', page: 'open-orders' },
      { label: 'Exchanges', page: 'exchanges' },
    ];
  }
  if (input.page === 'fills' || input.page === 'commissions') {
    return [
      { label: 'Fills', page: 'fills' },
      { label: 'Commissions', page: 'commissions' },
    ];
  }
  return [];
}

export function getDashboardActiveLabel(input: {
  readonly section: DashboardSection;
  readonly page: DashboardPage;
}): string {
  const secondary = getDashboardSecondaryNavigationItems(input)
    .find((item) => item.page === input.page);
  if (secondary) return secondary.label;

  const sectionItem = getDashboardSectionNavigationItems(input.section)
    .find((item) => item.page === input.page);
  if (sectionItem) return sectionItem.label;

  return DASHBOARD_NAVIGATION_ITEMS.find((item) => item.page === input.page)?.label ?? 'Overview';
}

export function getDashboardHistoryResource(page: DashboardPage): TradingHistoryResource {
  return page === 'overview'
    || page === 'operator'
    || page === 'bots'
    || page === 'markets'
    || page === 'exchanges'
    || page === 'open-orders'
    || page === 'github-prs'
    || page === 'scenario-runner'
    || page === 'ledger'
    ? 'orders'
    : page;
}

export function selectDashboardSection(section: DashboardSection): {
  readonly section: DashboardSection;
  readonly page: DashboardPage;
} {
  const pageBySection: Record<DashboardSection, DashboardPage> = {
    overview: 'overview',
    bots: 'bots',
    brokers: 'markets',
    github: 'github-prs',
    'scenario-runner': 'scenario-runner',
  };
  return {
    section,
    page: pageBySection[section],
  };
}

export function isDashboardPrimaryTabActive(input: {
  readonly section: DashboardSection;
  readonly page: DashboardPage;
  readonly item: DashboardSectionNavigationItem;
}): boolean {
  if (input.section === 'brokers') {
    if (input.item.label === 'Orders') {
      return input.page === 'orders' || input.page === 'open-orders' || input.page === 'exchanges';
    }
    if (input.item.label === 'History') {
      return input.page === 'fills' || input.page === 'commissions';
    }
  }
  return input.item.page === input.page;
}
