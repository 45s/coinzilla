import { describe, expect, it } from 'vitest';

import {
  DASHBOARD_NAVIGATION_ITEMS, DASHBOARD_THEMES, getDashboardActiveLabel, getDashboardHistoryResource,
  getDashboardSecondaryNavigationItems, getDashboardSectionNavigationItems, isDashboardPrimaryTabActive,
  isDashboardTheme, readSavedDashboardTheme, selectDashboardSection,
} from './app-model';

describe('Dashboard navigation policies', () => {
  it('defines direct primary destinations and context-specific secondary tabs', () => {
    expect(DASHBOARD_NAVIGATION_ITEMS.map((item) => item.page)).toEqual([
      'overview', 'bots', 'markets', 'trading', 'orders', 'fills', 'ledger', 'github-prs', 'scenario-runner', 'youtube-manager',
    ]);
    expect(DASHBOARD_NAVIGATION_ITEMS.map((item) => item.label)).not.toContain('Brokers');
    expect(getDashboardSectionNavigationItems('bots').map((item) => item.label))
      .toEqual(['Operators', 'Orders', 'Positions', 'Portfolio']);
    expect(getDashboardSectionNavigationItems('markets')).toEqual([]);
    expect(getDashboardSecondaryNavigationItems({ section: 'orders', page: 'orders' }).map((item) => item.page))
      .toEqual(['orders', 'open-orders', 'exchanges']);
    expect(getDashboardSecondaryNavigationItems({ section: 'history', page: 'fills' }).map((item) => item.page))
      .toEqual(['fills', 'commissions']);
    expect(getDashboardSecondaryNavigationItems({ section: 'trading', page: 'trading' }).map((item) => item.page))
      .toEqual(['trading', 'trading-demo']);
    expect(getDashboardSecondaryNavigationItems({ section: 'trading', page: 'trading-demo' }).map((item) => item.label))
      .toEqual(['Live Trading', 'Demo']);
    expect(getDashboardSecondaryNavigationItems({ section: 'bots', page: 'bots' })).toEqual([]);
    expect(getDashboardSecondaryNavigationItems({
      section: 'orders', page: 'orders', harvesterAvailable: false,
    })).toEqual([]);
  });

  it('resolves active labels and trading-history resource routing', () => {
    expect(getDashboardActiveLabel({ section: 'history', page: 'commissions' })).toBe('Commissions');
    expect(getDashboardActiveLabel({ section: 'bots', page: 'operator' })).toBe('Operators');
    expect(getDashboardActiveLabel({ section: 'overview', page: 'overview' })).toBe('Overview');
    expect(getDashboardActiveLabel({ section: 'trading', page: 'trading-demo' })).toBe('Demo');
    expect(getDashboardActiveLabel({ section: 'ledger', page: 'ledger' })).toBe('Ledger');
    expect(getDashboardHistoryResource('scenario-runner')).toBe('orders');
    expect(getDashboardHistoryResource('trading')).toBe('orders');
    expect(getDashboardHistoryResource('trading-demo')).toBe('orders');
    expect(getDashboardHistoryResource('youtube-manager')).toBeNull();
    expect(getDashboardHistoryResource('ledger')).toBe('orders');
    expect(getDashboardHistoryResource('fills')).toBe('fills');
    expect(getDashboardHistoryResource('commissions')).toBe('commissions');
  });

  it('maps each primary section to its landing page and keeps order-tab activation', () => {
    expect(selectDashboardSection('trading')).toEqual({ section: 'trading', page: 'trading' });
    expect(selectDashboardSection('orders')).toEqual({ section: 'orders', page: 'orders' });
    expect(selectDashboardSection('history')).toEqual({ section: 'history', page: 'fills' });
    expect(selectDashboardSection('ledger')).toEqual({ section: 'ledger', page: 'ledger' });
    expect(selectDashboardSection('scenario-runner')).toEqual({ section: 'scenario-runner', page: 'scenario-runner' });
    expect(selectDashboardSection('youtube-manager')).toEqual({ section: 'youtube-manager', page: 'youtube-manager' });
    const ordersTab = getDashboardSecondaryNavigationItems({ section: 'orders', page: 'open-orders' })
      .find((item) => item.label === 'Orders');
    expect(ordersTab).toBeDefined();
    if (!ordersTab) throw new Error('Expected Orders context tab.');
    expect(isDashboardPrimaryTabActive({
      section: 'orders', page: 'open-orders', item: { label: ordersTab.label, page: ordersTab.page, enabled: true },
    })).toBe(false);
  });
});

describe('Dashboard theme policy', () => {
  it('validates only declared theme values', () => {
    expect(DASHBOARD_THEMES).toEqual([{ value: 'light', label: 'Light' }, { value: 'dark', label: 'Dark' }]);
    expect(isDashboardTheme('light')).toBe(true);
    expect(isDashboardTheme('dark')).toBe(true);
    expect(isDashboardTheme('staradmin')).toBe(false);
    expect(isDashboardTheme('system')).toBe(false);
    expect(isDashboardTheme('unknown')).toBe(false);
  });

  it('defaults new, invalid and legacy saved preferences to light while preserving dark', () => {
    expect(readSavedDashboardTheme(null)).toBe('light');
    expect(readSavedDashboardTheme({ getItem: () => null })).toBe('light');
    expect(readSavedDashboardTheme({ getItem: () => 'dark' })).toBe('dark');
    expect(readSavedDashboardTheme({ getItem: () => 'staradmin' })).toBe('light');
    expect(readSavedDashboardTheme({ getItem: () => 'system' })).toBe('light');
    expect(readSavedDashboardTheme({ getItem: () => 'unknown' })).toBe('light');
    expect(readSavedDashboardTheme({ getItem: () => { throw new Error('storage unavailable'); } })).toBe('light');
  });
});
