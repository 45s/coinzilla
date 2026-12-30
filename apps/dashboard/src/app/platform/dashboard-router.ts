import { Injectable, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router } from '@angular/router';
import { filter } from 'rxjs';

import {
  getDashboardPageUrl,
  getDashboardSectionUrl,
  type DashboardPage,
  type DashboardSection,
} from '../app-model';

/** Owns URL synchronization and browser-history integration for the Dashboard shell. */
@Injectable({ providedIn: 'root' })
export class DashboardRouterAdapter {
  private readonly router = inject(Router);

  readonly activeSection = signal<DashboardSection>('overview');
  readonly activePage = signal<DashboardPage>('overview');

  constructor() {
    this.router.events.pipe(
      filter((event): event is NavigationEnd => event instanceof NavigationEnd),
      takeUntilDestroyed(),
    ).subscribe(() => this.syncRouteState());
    this.syncRouteState();
  }

  sectionUrl(section: DashboardSection): string {
    return getDashboardSectionUrl(section);
  }

  pageUrl(page: DashboardPage): string {
    return getDashboardPageUrl(this.activeSection(), page);
  }

  navigateToSection(section: DashboardSection): void {
    void this.router.navigateByUrl(getDashboardSectionUrl(section));
  }

  navigateToPage(page: DashboardPage): void {
    void this.router.navigateByUrl(getDashboardPageUrl(this.activeSection(), page));
  }

  navigateToOverview(): void {
    void this.router.navigateByUrl('/overview', { replaceUrl: true });
  }

  private syncRouteState(): void {
    let route = this.router.routerState.snapshot.root;
    while (route.firstChild) route = route.firstChild;
    const data = route.data as {
      readonly section?: DashboardSection;
      readonly page?: DashboardPage;
    };
    if (!data.section || !data.page) return;
    this.activeSection.set(data.section);
    this.activePage.set(data.page);
  }
}
