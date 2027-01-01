import { describe, expect, it } from 'vitest';

import { SYSTEM_UI_ROUTES } from './app-routing';

function routeAt(path: string) {
  return SYSTEM_UI_ROUTES.find((route) => route.path === path);
}

function nestedRouteAt(paths: readonly string[]) {
  let routes = SYSTEM_UI_ROUTES;
  let match = undefined as (typeof SYSTEM_UI_ROUTES)[number] | undefined;
  for (const path of paths) {
    match = routes.find((route) => route.path === path);
    if (!match) return undefined;
    routes = match.children ?? [];
  }
  return match;
}

describe('SystemUi deep-link routes', () => {
  it('groups trading destinations while keeping Overview available during outages', () => {
    const trading = routeAt('trading');
    expect(trading?.canActivate, 'The Trading shell must not block its read-only Overview landing page.').toBeUndefined();
    expect(nestedRouteAt(['trading', 'bots', ''])?.canActivate, 'Bots must remain gated by Harvester availability.').toBeDefined();
    expect(trading?.children?.map((route) => route.path)).toEqual([
      '', 'bots', 'markets', 'console', 'demo', 'orders', 'ledger',
    ]);
    expect(nestedRouteAt(['trading', ''])?.data).toMatchObject({ section: 'trading', page: 'overview' });
    expect(nestedRouteAt(['trading', 'bots', ''])?.data).toMatchObject({ section: 'trading', page: 'bots' });
    expect(nestedRouteAt(['trading', 'bots', 'operators'])?.data).toMatchObject({ section: 'trading', page: 'operator' });
    expect(nestedRouteAt(['trading', 'markets'])?.data).toMatchObject({ section: 'trading', page: 'markets' });
    expect(nestedRouteAt(['trading', 'console'])?.data).toMatchObject({ section: 'trading', page: 'trading' });
    expect(nestedRouteAt(['trading', 'ledger', ''])?.data).toMatchObject({ section: 'trading', page: 'ledger' });
  });

  it('nests Orders and Ledger History under Trading', () => {
    expect(nestedRouteAt(['trading', 'orders', 'open'])?.data).toMatchObject({ section: 'trading', page: 'open-orders' });
    expect(nestedRouteAt(['trading', 'orders', 'exchanges'])?.data).toMatchObject({ section: 'trading', page: 'exchanges' });
    expect(nestedRouteAt(['trading', 'ledger', 'history', 'fills'])?.data).toMatchObject({ section: 'trading', page: 'fills' });
    expect(nestedRouteAt(['trading', 'ledger', 'history', 'commissions'])?.data).toMatchObject({ section: 'trading', page: 'commissions' });
  });

  it('keeps independent tools as separate first-level destinations', () => {
    expect(routeAt('github')?.data).toMatchObject({ section: 'github', page: 'github-prs' });
    expect(routeAt('scenario-runner')?.data).toMatchObject({ section: 'scenario-runner', page: 'scenario-runner' });
    expect(routeAt('youtube-manager')?.data).toMatchObject({ section: 'youtube-manager', page: 'youtube-manager' });
  });

  it('redirects legacy trading bookmarks to the new grouped routes', () => {
    expect(routeAt('overview')?.redirectTo).toBe('trading');
    expect(routeAt('bots')?.children?.find((route) => route.path === '')?.redirectTo).toBe('/trading/bots');
    expect(routeAt('markets')?.redirectTo).toBe('trading/markets');
    expect(routeAt('trading-console')?.redirectTo).toBe('trading/console');
    expect(routeAt('orders')?.children?.find((route) => route.path === '')?.redirectTo).toBe('/trading/orders');
    expect(routeAt('ledger')?.children?.find((route) => route.path === '')?.redirectTo).toBe('/trading/ledger');
    expect(routeAt('history')?.children?.find((route) => route.path === 'fills')?.redirectTo).toBe('/trading/ledger/history/fills');
    expect(routeAt('history')?.children?.find((route) => route.path === 'commissions')?.redirectTo).toBe('/trading/ledger/history/commissions');
    expect(routeAt('')?.redirectTo).toBe('trading');
    expect(routeAt('**')?.redirectTo).toBe('trading');
  });
});
