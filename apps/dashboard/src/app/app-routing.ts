import { Component, inject } from '@angular/core';
import { Router, RouterOutlet, type CanActivateFn, type Routes } from '@angular/router';

import type { DashboardPage, DashboardSection } from './app-model';
import { HarvesterAvailabilityService } from './harvester-availability.service';

/** Empty route target; the persistent application shell renders the selected feature. */
@Component({
  selector: 'app-dashboard-route-marker',
  standalone: true,
  imports: [RouterOutlet],
  template: '<router-outlet />',
})
export class DashboardRouteMarkerComponent {}

/** Direct links must not expose Harvester workspaces while the local API is unavailable. */
const requireHarvesterAvailability: CanActivateFn = () => {
  const availability = inject(HarvesterAvailabilityService);
  return availability.state() !== 'unavailable' || inject(Router).parseUrl('/overview');
};

interface DashboardRouteMetadata {
  readonly section: DashboardSection;
  readonly page: DashboardPage;
}

function workspace(path: string, section: DashboardSection, page: DashboardPage, harvester = true) {
  return {
    path,
    ...(path === '' ? { pathMatch: 'full' as const } : {}),
    component: DashboardRouteMarkerComponent,
    data: { section, page } satisfies DashboardRouteMetadata,
    ...(harvester ? { canActivate: [requireHarvesterAvailability] } : {}),
  };
}

export const DASHBOARD_ROUTES: Routes = [
  { path: '', pathMatch: 'full', redirectTo: 'overview' },
  workspace('overview', 'overview', 'overview', false),
  {
    path: 'bots',
    component: DashboardRouteMarkerComponent,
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
    component: DashboardRouteMarkerComponent,
    canActivate: [requireHarvesterAvailability],
    children: [
      workspace('', 'orders', 'orders'),
      workspace('open', 'orders', 'open-orders'),
      workspace('exchanges', 'orders', 'exchanges'),
    ],
  },
  {
    path: 'history',
    component: DashboardRouteMarkerComponent,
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
