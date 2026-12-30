import { describe, expect, it } from 'vitest';

import { SYSTEM_UI_ROUTES } from './app-routing';

function routeAt(path: string) {
  return SYSTEM_UI_ROUTES.find((route) => route.path === path);
}

describe('SystemUi deep-link routes', () => {
  it('defines every first-level workspace and its route metadata', () => {
    for (const [path, section, page] of [
      ['overview', 'overview', 'overview'],
      ['markets', 'markets', 'markets'],
      ['trading-console', 'trading', 'trading'],
      ['ledger', 'ledger', 'ledger'],
      ['github', 'github', 'github-prs'],
      ['scenario-runner', 'scenario-runner', 'scenario-runner'],
      ['youtube-manager', 'youtube-manager', 'youtube-manager'],
    ]) {
      expect(routeAt(path)?.data).toMatchObject({ section, page });
    }
  });

  it('defines distinct child routes for every contextual subpage', () => {
    const children = (path: string) => routeAt(path)?.children ?? [];
    expect(children('bots').map((route) => [route.path, route.data?.['page']])).toEqual([
      ['', 'bots'], ['operators', 'operator'], ['orders', 'orders'], ['portfolio', undefined],
    ]);
    expect(children('orders').map((route) => [route.path, route.data?.['page']])).toEqual([
      ['', 'orders'], ['open', 'open-orders'], ['exchanges', 'exchanges'],
    ]);
    expect(children('history').map((route) => [route.path, route.data?.['page']])).toEqual([
      ['fills', 'fills'], ['commissions', 'commissions'], ['', undefined],
    ]);
  });

  it('redirects the root and unknown paths to Overview', () => {
    expect(routeAt('')?.redirectTo).toBe('overview');
    expect(routeAt('**')?.redirectTo).toBe('overview');
  });
});
