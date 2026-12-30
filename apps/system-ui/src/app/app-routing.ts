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
  return availability.state() !== 'unavailable' || inject(Router).parseUrl('/overview');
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
  { path: '', pathMatch: 'full', redirectTo: 'overview' },
  workspace('overview', 'overview', 'overview', false),
  {
    path: 'bots',
    component: SystemUiRouteMarkerComponent,
    canActivate: [requireHarvesterAvailability],
    children: [
      workspace('', 'bots', 'bots'),
      workspace('operators', 'bots', 'operator'),
      workspace('orders', 'bots', 'orders'),
      { path: 'portfolio', pathMatch: 'full', redirectTo: '' },
    ],
  },
  workspace('markets', 'markets', 'markets'),
  workspace('trading-console', 'trading', 'trading'),
  {
    path: 'orders',
    component: SystemUiRouteMarkerComponent,
    canActivate: [requireHarvesterAvailability],
    children: [
      workspace('', 'orders', 'orders'),
      workspace('open', 'orders', 'open-orders'),
      workspace('exchanges', 'orders', 'exchanges'),
    ],
  },
  {
    path: 'history',
    component: SystemUiRouteMarkerComponent,
    canActivate: [requireHarvesterAvailability],
    children: [
      workspace('fills', 'history', 'fills'),
      workspace('commissions', 'history', 'commissions'),
      { path: '', pathMatch: 'full', redirectTo: 'fills' },
    ],
  },
  workspace('ledger', 'ledger', 'ledger'),
  workspace('github', 'github', 'github-prs', false),
  workspace('scenario-runner', 'scenario-runner', 'scenario-runner'),
  workspace('youtube-manager', 'youtube-manager', 'youtube-manager'),
  { path: '**', redirectTo: 'overview' },
];
