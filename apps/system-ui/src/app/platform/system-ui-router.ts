import { Injectable, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router } from '@angular/router';
import { filter } from 'rxjs';

import {
  getSystemUiPageUrl,
  getSystemUiSectionUrl,
  type SystemUiPage,
  type SystemUiSection,
} from '../app-model';

/** Owns URL synchronization and browser-history integration for the SystemUi shell. */
@Injectable({ providedIn: 'root' })
export class SystemUiRouterAdapter {
  private readonly router = inject(Router);

  readonly activeSection = signal<SystemUiSection>('overview');
  readonly activePage = signal<SystemUiPage>('overview');

  constructor() {
    this.router.events.pipe(
      filter((event): event is NavigationEnd => event instanceof NavigationEnd),
      takeUntilDestroyed(),
    ).subscribe(() => this.syncRouteState());
    this.syncRouteState();
  }

  sectionUrl(section: SystemUiSection): string {
    return getSystemUiSectionUrl(section);
  }

  pageUrl(page: SystemUiPage): string {
    return getSystemUiPageUrl(this.activeSection(), page);
  }

  navigateToSection(section: SystemUiSection): void {
    void this.router.navigateByUrl(getSystemUiSectionUrl(section));
  }

  navigateToPage(page: SystemUiPage): void {
    void this.router.navigateByUrl(getSystemUiPageUrl(this.activeSection(), page));
  }

  navigateToOverview(): void {
    void this.router.navigateByUrl('/overview', { replaceUrl: true });
  }

  private syncRouteState(): void {
    let route = this.router.routerState.snapshot.root;
    while (route.firstChild) route = route.firstChild;
    const data = route.data as {
      readonly section?: SystemUiSection;
      readonly page?: SystemUiPage;
    };
    if (!data.section || !data.page) return;
    this.activeSection.set(data.section);
    this.activePage.set(data.page);
  }
}
