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
  { path: 'overview', pathMatch: 'full', redirectTo: 'trading' },
  { path: 'bots', pathMatch: 'full', redirectTo: 'trading/bots' },
  { path: 'markets', pathMatch: 'full', redirectTo: 'trading/markets' },
  { path: 'trading-console', pathMatch: 'full', redirectTo: 'trading/console' },
  { path: 'orders', pathMatch: 'full', redirectTo: 'trading/orders' },
  { path: 'ledger', pathMatch: 'full', redirectTo: 'trading/ledger' },
  { path: 'ledger/history/fills', pathMatch: 'full', redirectTo: 'trading/ledger/history/fills' },
  { path: 'ledger/history/commissions', pathMatch: 'full', redirectTo: 'trading/ledger/history/commissions' },
  { path: 'history', pathMatch: 'full', redirectTo: 'trading/ledger/history/fills' },
  { path: 'bots', pathMatch: 'full', redirectTo: 'trading/bots' },
  { path: 'bots/operators', pathMatch: 'full', redirectTo: 'trading/bots' },
  { path: 'bots/orders', pathMatch: 'full', redirectTo: 'trading/orders' },
  { path: 'orders', pathMatch: 'full', redirectTo: 'trading/orders' },
  { path: 'orders/open', pathMatch: 'full', redirectTo: 'trading/orders/open' },
  { path: 'orders/exchanges', pathMatch: 'full', redirectTo: 'trading/orders/exchanges' },
  { path: 'history', component: SystemUiRouteMarkerComponent, children: [
    { path: '', pathMatch: 'full', redirectTo: 'fills' },
    { path: 'fills', pathMatch: 'full', redirectTo: '/trading/ledger/history/fills' },
    { path: 'commissions', pathMatch: 'full', redirectTo: '/trading/ledger/history/commissions' },
  ] },
  { path: 'ledger', component: SystemUiRouteMarkerComponent, children: [
    { path: '', pathMatch: 'full', redirectTo: '/trading/ledger' },
    { path: 'history/fills', pathMatch: 'full', redirectTo: '/trading/ledger/history/fills' },
    { path: 'history/commissions', pathMatch: 'full', redirectTo: '/trading/ledger/history/commissions' },
  ] },
  { path: '**', redirectTo: 'trading' },
];
