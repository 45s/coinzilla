import { describe, expect, it } from 'vitest';

import {
  DASHBOARD_NAVIGATION_ITEMS,
  DASHBOARD_THEMES,
  getDashboardActiveLabel,
  getDashboardHistoryResource,
  getDashboardSecondaryNavigationItems,
  getDashboardSectionNavigationItems,
  isDashboardPrimaryTabActive,
  isDashboardTheme,
  readSavedDashboardTheme,
  selectDashboardSection,
} from './app-model';

describe('Dashboard navigation policies', () => {
  it('provides the expected section navigation and context-specific secondary tabs', () => {
    expect(DASHBOARD_NAVIGATION_ITEMS.map((item) => item.page)).toEqual([
      'overview',
      'bots',
      'markets',
      'github-prs',
      'scenario-runner',
    ]);
    expect(getDashboardSectionNavigationItems('brokers').map((item) => item.label)).toEqual([
      'Markets',
      'Orders',
      'History',
      'Ledger',
    ]);
    expect(getDashboardSectionNavigationItems('bots').find((item) => item.label === 'Positions')).toMatchObject({
      page: null,
      enabled: false,
    });
    expect(getDashboardSecondaryNavigationItems({
      section: 'brokers',
      page: 'orders',
    }).map((item) => item.page)).toEqual(['orders', 'open-orders', 'exchanges']);
    expect(getDashboardSecondaryNavigationItems({
      section: 'brokers',
      page: 'fills',
    }).map((item) => item.page)).toEqual(['fills', 'commissions']);
    expect(getDashboardSecondaryNavigationItems({
      section: 'bots',
      page: 'bots',
    })).toEqual([]);
  });

  it('resolves active labels and trading-history resource routing', () => {
    expect(getDashboardActiveLabel({ section: 'brokers', page: 'commissions' })).toBe('Commissions');
    expect(getDashboardActiveLabel({ section: 'bots', page: 'operator' })).toBe('Operators');
    expect(getDashboardActiveLabel({ section: 'overview', page: 'overview' })).toBe('Overview');
    expect(getDashboardActiveLabel({ section: 'brokers', page: 'ledger' })).toBe('Ledger');
    expect(getDashboardHistoryResource('scenario-runner')).toBe('orders');
    expect(getDashboardHistoryResource('ledger')).toBe('orders');
    expect(getDashboardHistoryResource('fills')).toBe('fills');
    expect(getDashboardHistoryResource('commissions')).toBe('commissions');
  });

  it('maps selected sections to their landing page and preserves grouped tab activation', () => {
    expect(selectDashboardSection('brokers')).toEqual({ section: 'brokers', page: 'markets' });
    expect(selectDashboardSection('scenario-runner')).toEqual({
      section: 'scenario-runner',
      page: 'scenario-runner',
    });
    const ordersTab = getDashboardSectionNavigationItems('brokers')
      .find((item) => item.label === 'Orders');
    expect(ordersTab).toBeDefined();
    if (!ordersTab) throw new Error('Expected the Brokers Orders tab to exist.');
    expect(isDashboardPrimaryTabActive({
      section: 'brokers',
      page: 'open-orders',
      item: ordersTab,
    })).toBe(true);
  });
});

describe('Dashboard theme policy', () => {
  it('validates only declared theme values', () => {
    expect(DASHBOARD_THEMES, 'the theme picker must expose only the canonical Light and Dark choices').toEqual([
      { value: 'light', label: 'Light' },
      { value: 'dark', label: 'Dark' },
    ]);
    expect(isDashboardTheme('light'), 'Light must be a supported dashboard theme').toBe(true);
    expect(isDashboardTheme('dark'), 'Dark must be a supported dashboard theme').toBe(true);
    expect(isDashboardTheme('staradmin'), 'legacy StarAdmin must no longer be selectable').toBe(false);
    expect(isDashboardTheme('system'), 'OS-dependent System mode must no longer be selectable').toBe(false);
    expect(isDashboardTheme('unknown'), 'unknown theme identifiers must be rejected').toBe(false);
  });

  it('defaults new, invalid and legacy saved preferences to light while preserving dark', () => {
    expect(readSavedDashboardTheme(null), 'missing storage must use the Light default').toBe('light');
    expect(readSavedDashboardTheme({ getItem: () => null }), 'a first visit must use Light').toBe('light');
    expect(readSavedDashboardTheme({ getItem: () => 'dark' }), 'an explicit Dark preference must survive reload').toBe('dark');
    expect(readSavedDashboardTheme({ getItem: () => 'staradmin' }), 'legacy StarAdmin preferences must fall back to Light').toBe('light');
    expect(readSavedDashboardTheme({ getItem: () => 'system' }), 'legacy System preferences must fall back to Light').toBe('light');
    expect(readSavedDashboardTheme({ getItem: () => 'unknown' }), 'invalid saved themes must fall back to Light').toBe('light');
    expect(readSavedDashboardTheme({
      getItem: () => { throw new Error('storage unavailable'); },
    }), 'storage exceptions must not prevent the Light default').toBe('light');
  });
});


describe('Harvester offline navigation regression', () => {
  it('hides every Brokers destination when Harvester is unavailable', () => {
    expect(
      getDashboardSectionNavigationItems('brokers', false),
      'all current Brokers destinations depend on the Harvester API and must be hidden offline',
    ).toEqual([]);
  });
});
