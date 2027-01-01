import { describe, expect, it } from 'vitest';

import {
  SYSTEM_UI_NAVIGATION_ITEMS, SYSTEM_UI_THEMES, getSystemUiActiveLabel, getSystemUiHistoryResource,
  getSystemUiSecondaryNavigationItems, getSystemUiTertiaryNavigationItems, getSystemUiSectionNavigationItems, getSystemUiPageUrl,
  getSystemUiSectionUrl, isSystemUiPrimaryTabActive, isSystemUiSecondaryTabActive,
  isSystemUiTheme, readSavedSystemUiTheme, selectSystemUiSection,
} from './app-model';

describe('SystemUi navigation policies', () => {
  it('defines direct primary destinations and context-specific secondary tabs', () => {
    expect(SYSTEM_UI_NAVIGATION_ITEMS.map((item) => item.page)).toEqual([
      'overview', 'github-prs', 'scenario-runner', 'youtube-manager',
    ]);
    expect(SYSTEM_UI_NAVIGATION_ITEMS.map((item) => item.label)).not.toContain('Brokers');
    expect(getSystemUiSectionNavigationItems('trading').map((item) => item.label))
      .toEqual(['Overview', 'Bots', 'Markets', 'Trading Console', 'Orders', 'Ledger']);
    expect(getSystemUiSectionNavigationItems('bots').map((item) => item.label))
      .toEqual(['Operators', 'Orders', 'Positions', 'Portfolio']);
    expect(getSystemUiSectionNavigationItems('markets')).toEqual([]);
    expect(getSystemUiSecondaryNavigationItems({ section: 'trading', page: 'trading' }).map((item) => item.page))
      .toEqual(['trading', 'trading-demo']);
    expect(getSystemUiSecondaryNavigationItems({ section: 'trading', page: 'trading-demo' }).map((item) => item.label))
      .toEqual(['Live Trading', 'Demo']);
    expect(getSystemUiSecondaryNavigationItems({ section: 'trading', page: 'bots' }).map((item) => item.page))
      .toEqual(['bots', 'operator']);
    expect(getSystemUiSecondaryNavigationItems({ section: 'trading', page: 'orders' }).map((item) => item.page))
      .toEqual(['open-orders', 'exchanges']);
    expect(getSystemUiSecondaryNavigationItems({ section: 'trading', page: 'fills' }).map((item) => item.page))
      .toEqual(['ledger', 'fills']);
    expect(getSystemUiTertiaryNavigationItems('commissions').map((item) => item.page))
      .toEqual(['fills', 'commissions']);
    expect(getSystemUiSecondaryNavigationItems({ section: 'bots', page: 'bots' })).toEqual([]);
    expect(getSystemUiSecondaryNavigationItems({
      section: 'trading', page: 'orders', harvesterAvailable: false,
    })).toEqual([]);
  });

  it('resolves active labels and trading-history resource routing', () => {
    expect(getSystemUiActiveLabel({ section: 'trading', page: 'commissions' })).toBe('History');
    expect(getSystemUiActiveLabel({ section: 'bots', page: 'operator' })).toBe('Operators');
    expect(getSystemUiActiveLabel({ section: 'trading', page: 'overview' })).toBe('Overview');
    expect(getSystemUiActiveLabel({ section: 'trading', page: 'trading-demo' })).toBe('Demo');
    expect(getSystemUiActiveLabel({ section: 'trading', page: 'ledger' })).toBe('Ledger');
    expect(getSystemUiHistoryResource('scenario-runner')).toBe('orders');
    expect(getSystemUiHistoryResource('trading')).toBe('orders');
    expect(getSystemUiHistoryResource('trading-demo')).toBe('orders');
    expect(getSystemUiHistoryResource('youtube-manager')).toBeNull();
    expect(getSystemUiHistoryResource('ledger')).toBe('orders');
    expect(getSystemUiHistoryResource('fills')).toBe('fills');
    expect(getSystemUiHistoryResource('commissions')).toBe('commissions');
  });

  it('provides stable paths for every workspace and contextual subpage', () => {
    expect(getSystemUiSectionUrl('overview')).toBe('/trading');
    expect(getSystemUiSectionUrl('bots')).toBe('/trading/bots');
    expect(getSystemUiSectionUrl('markets')).toBe('/trading/markets');
    expect(getSystemUiSectionUrl('trading')).toBe('/trading');
    expect(getSystemUiSectionUrl('orders')).toBe('/trading/orders');
    expect(getSystemUiSectionUrl('history')).toBe('/trading/ledger/history/fills');
    expect(getSystemUiSectionUrl('ledger')).toBe('/trading/ledger');
    expect(getSystemUiSectionUrl('github')).toBe('/github');
    expect(getSystemUiSectionUrl('scenario-runner')).toBe('/scenario-runner');
    expect(getSystemUiSectionUrl('youtube-manager')).toBe('/youtube-manager');
    expect(getSystemUiPageUrl('bots', 'operator')).toBe('/trading/bots/operators');
    expect(getSystemUiPageUrl('bots', 'orders')).toBe('/trading/orders');
    expect(getSystemUiPageUrl('orders', 'open-orders')).toBe('/trading/orders/open');
    expect(getSystemUiPageUrl('orders', 'exchanges')).toBe('/trading/orders/exchanges');
    expect(getSystemUiPageUrl('trading', 'operator')).toBe('/trading/bots/operators');
    expect(getSystemUiPageUrl('trading', 'trading-demo')).toBe('/trading/demo');
    expect(getSystemUiPageUrl('trading', 'ledger')).toBe('/trading/ledger');
    expect(getSystemUiPageUrl('trading', 'fills')).toBe('/trading/ledger/history/fills');
    expect(getSystemUiPageUrl('trading', 'commissions')).toBe('/trading/ledger/history/commissions');
  });

  it('maps each primary section to its landing page and keeps order-tab activation', () => {
    expect(selectSystemUiSection('trading')).toEqual({ section: 'trading', page: 'overview' });
    expect(selectSystemUiSection('orders')).toEqual({ section: 'orders', page: 'orders' });
    expect(selectSystemUiSection('history')).toEqual({ section: 'history', page: 'fills' });
    expect(selectSystemUiSection('ledger')).toEqual({ section: 'ledger', page: 'ledger' });
    expect(selectSystemUiSection('scenario-runner')).toEqual({ section: 'scenario-runner', page: 'scenario-runner' });
    expect(selectSystemUiSection('youtube-manager')).toEqual({ section: 'youtube-manager', page: 'youtube-manager' });
    const openOrdersTab = getSystemUiSecondaryNavigationItems({ section: 'trading', page: 'open-orders' })
      .find((item) => item.label === 'Open Orders');
    expect(openOrdersTab, 'Orders must expose Open Orders as a contextual subpage.').toBeDefined();
    if (!openOrdersTab) throw new Error('Expected Open Orders context tab.');
    expect(isSystemUiSecondaryTabActive('open-orders', openOrdersTab), 'The selected Open Orders subpage must be active.').toBe(true);
    const botsWorkspaceTab = getSystemUiSectionNavigationItems('trading').find((item) => item.page === 'bots');
    expect(botsWorkspaceTab, 'Operators must remain nested beneath the Trading Bots destination.').toBeDefined();
    if (!botsWorkspaceTab) throw new Error('Expected Trading Bots workspace tab.');
    expect(isSystemUiPrimaryTabActive({ section: 'trading', page: 'operator', item: botsWorkspaceTab }), 'Operators must keep Bots active in the Trading navigation.').toBe(true);
    const ordersWorkspaceTab = getSystemUiSectionNavigationItems('trading').find((item) => item.page === 'orders');
    expect(ordersWorkspaceTab, 'Nested order pages must retain their Trading workspace parent tab.').toBeDefined();
    if (!ordersWorkspaceTab) throw new Error('Expected Trading Orders workspace tab.');
    expect(isSystemUiPrimaryTabActive({ section: 'trading', page: 'open-orders', item: ordersWorkspaceTab }), 'Open Orders must keep Orders active in the Trading navigation.').toBe(true);
    const historyTab = getSystemUiSecondaryNavigationItems({ section: 'trading', page: 'commissions' })
      .find((item) => item.label === 'History');
    expect(historyTab, 'Ledger must expose History as a nested tab.').toBeDefined();
    if (!historyTab) throw new Error('Expected Ledger History navigation tab.');
    expect(isSystemUiSecondaryTabActive('commissions', historyTab), 'Both Fills and Commissions must activate the shared History tab.').toBe(true);
  });
});

describe('SystemUi theme policy', () => {
  it('validates only declared theme values', () => {
    expect(SYSTEM_UI_THEMES).toEqual([{ value: 'light', label: 'Light' }, { value: 'dark', label: 'Dark' }]);
    expect(isSystemUiTheme('light')).toBe(true);
    expect(isSystemUiTheme('dark')).toBe(true);
    expect(isSystemUiTheme('staradmin')).toBe(false);
    expect(isSystemUiTheme('system')).toBe(false);
    expect(isSystemUiTheme('unknown')).toBe(false);
  });

  it('defaults new, invalid and legacy saved preferences to light while preserving dark', () => {
    expect(readSavedSystemUiTheme(null)).toBe('light');
    expect(readSavedSystemUiTheme({ getItem: () => null })).toBe('light');
    expect(readSavedSystemUiTheme({ getItem: () => 'dark' })).toBe('dark');
    expect(readSavedSystemUiTheme({ getItem: () => 'staradmin' })).toBe('light');
    expect(readSavedSystemUiTheme({ getItem: () => 'system' })).toBe('light');
    expect(readSavedSystemUiTheme({ getItem: () => 'unknown' })).toBe('light');
    expect(readSavedSystemUiTheme({ getItem: () => { throw new Error('storage unavailable'); } })).toBe('light');
  });
});
