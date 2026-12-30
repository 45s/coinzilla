import { Component, inject } from '@angular/core';
import { Router, RouterOutlet, type CanActivateFn, type Routes } from '@angular/router';

import type { SystemUiPage, SystemUiSection } from './app-model';
import { HarvesterAvailabilityService } from './harvester-availability.service';

/** Empty route target; the persistent application shell renders the selected feature. */
@Component({
  selector: 'app-system-ui-route-marker',
  standalone: true,
  imports: [RouterOutlet],
  template: '<router-outlet />',
})
export class SystemUiRouteMarkerComponent {}

/** Direct links must not expose Harvester workspaces while the local API is unavailable. */
const requireHarvesterAvailability: CanActivateFn = () => {
  const availability = inject(HarvesterAvailabilityService);
  return availability.state() !== 'unavailable' || inject(Router).parseUrl('/trading');
};

interface SystemUiRouteMetadata {
  readonly section: SystemUiSection;
  readonly page: SystemUiPage;
}

function workspace(path: string, section: SystemUiSection, page: SystemUiPage, harvester = true) {
  return {
    path,
    ...(path === '' ? { pathMatch: 'full' as const } : {}),
    component: SystemUiRouteMarkerComponent,
    data: { section, page } satisfies SystemUiRouteMetadata,
    ...(harvester ? { canActivate: [requireHarvesterAvailability] } : {}),
  };
}

function legacyRedirect(path: string, target: string) {
  return { path, pathMatch: 'full' as const, redirectTo: target };
}

export const SYSTEM_UI_ROUTES: Routes = [
  { path: '', pathMatch: 'full', redirectTo: 'trading' },
  {
    path: 'trading',
    component: SystemUiRouteMarkerComponent,
    canActivate: [requireHarvesterAvailability],
    children: [
      workspace('', 'trading', 'overview'),
      workspace('bots', 'trading', 'bots'),
      workspace('markets', 'trading', 'markets'),
      workspace('console', 'trading', 'trading'),
      {
        path: 'orders',
        component: SystemUiRouteMarkerComponent,
        children: [
          workspace('', 'trading', 'orders'),
          workspace('open', 'trading', 'open-orders'),
          workspace('exchanges', 'trading', 'exchanges'),
        ],
      },
      {
        path: 'ledger',
        component: SystemUiRouteMarkerComponent,
        children: [
          workspace('', 'trading', 'ledger'),
          {
            path: 'history',
            component: SystemUiRouteMarkerComponent,
            children: [
              workspace('fills', 'trading', 'fills'),
              workspace('commissions', 'trading', 'commissions'),
              { path: '', pathMatch: 'full', redirectTo: 'fills' },
            ],
          },
        ],
      },
    ],
  },
  workspace('github', 'github', 'github-prs', false),
  workspace('scenario-runner', 'scenario-runner', 'scenario-runner'),
  workspace('youtube-manager', 'youtube-manager', 'youtube-manager'),
  // Preserve bookmarks created before Trading became the parent workspace.
  legacyRedirect('overview', 'trading'),
  legacyRedirect('markets', 'trading/markets'),
  legacyRedirect('trading-console', 'trading/console'),
  {
    path: 'bots',
    component: SystemUiRouteMarkerComponent,
    children: [
      { path: '', pathMatch: 'full', redirectTo: '/trading/bots' },
      { path: 'operators', pathMatch: 'full', redirectTo: '/trading/bots' },
      { path: 'orders', pathMatch: 'full', redirectTo: '/trading/orders' },
    ],
  },
  {
    path: 'orders',
    component: SystemUiRouteMarkerComponent,
    children: [
      { path: '', pathMatch: 'full', redirectTo: '/trading/orders' },
      { path: 'open', pathMatch: 'full', redirectTo: '/trading/orders/open' },
      { path: 'exchanges', pathMatch: 'full', redirectTo: '/trading/orders/exchanges' },
    ],
  },
  {
    path: 'ledger',
    component: SystemUiRouteMarkerComponent,
    children: [
      { path: '', pathMatch: 'full', redirectTo: '/trading/ledger' },
      { path: 'history/fills', pathMatch: 'full', redirectTo: '/trading/ledger/history/fills' },
      { path: 'history/commissions', pathMatch: 'full', redirectTo: '/trading/ledger/history/commissions' },
    ],
  },
  {
    path: 'history',
    component: SystemUiRouteMarkerComponent,
    children: [
      { path: '', pathMatch: 'full', redirectTo: '/trading/ledger/history/fills' },
      { path: 'fills', pathMatch: 'full', redirectTo: '/trading/ledger/history/fills' },
      { path: 'commissions', pathMatch: 'full', redirectTo: '/trading/ledger/history/commissions' },
    ],
  },
  { path: '**', redirectTo: 'trading' },
];
