import { DOCUMENT } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, effect, inject, signal } from '@angular/core';
import { RouterLink, RouterOutlet } from '@angular/router';

import {
  DASHBOARD_NAVIGATION_ITEMS,
  getDashboardActiveLabel,
  getDashboardHistoryResource,
  getDashboardSecondaryNavigationItems,
  getDashboardSectionNavigationItems,
  isDashboardPrimaryTabActive,
  isDashboardTheme,
  selectDashboardSection,
  type DashboardPage,
  type DashboardSection,
  type DashboardSectionNavigationItem,
  type DashboardTheme,
} from './app-model';
import { OverviewComponent } from './features/overview/overview';
import { TradingHistoryComponent } from './features/trading-history/page';
import { OperatorComponent } from './features/operator/page';
import { MarketScreenerComponent } from './features/market-screener/page';
import { TradingComponent } from './features/trading/page';
import { ExchangesComponent } from './features/exchanges/page';
import { OpenOrdersComponent } from './features/open-orders/page';
import { BotsComponent } from './features/bots/page';
import { GitHubPullRequestsComponent } from './features/github-prs/page';
import { ScenarioRunnerComponent } from './features/scenario-runner/page';
import { LedgerComponent } from './features/ledger/page';
import { YouTubeManagerComponent } from './features/youtube-manager/page';
import { createBrowserDashboardThemePort } from './platform/dashboard-theme';
import { DashboardRouterAdapter } from './platform/dashboard-router';
import { HarvesterAvailabilityService } from './harvester-availability.service';
import { isHarvesterDependentPage, shouldShowHarvesterNavigation } from './harvester-availability';

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [
    OverviewComponent,
    TradingHistoryComponent,
    OperatorComponent,
    BotsComponent,
    MarketScreenerComponent,
    TradingComponent,
    ExchangesComponent,
    OpenOrdersComponent,
    GitHubPullRequestsComponent,
    ScenarioRunnerComponent,
    LedgerComponent,
    YouTubeManagerComponent,
    RouterLink,
    RouterOutlet,
  ],
  templateUrl: './app.html',
  styleUrl: './app.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AppComponent {
  private readonly themePort = createBrowserDashboardThemePort(inject(DOCUMENT));
  private readonly harvesterAvailability = inject(HarvesterAvailabilityService);
  private readonly dashboardRouter = inject(DashboardRouterAdapter);

  readonly navigationItems = computed(() => shouldShowHarvesterNavigation(this.harvesterAvailability.state())
    ? DASHBOARD_NAVIGATION_ITEMS
    : DASHBOARD_NAVIGATION_ITEMS.filter((item) => item.section === 'overview' || item.section === 'github'));

  readonly sectionNavigationItems = computed(() =>
    getDashboardSectionNavigationItems(
      this.activeSection(),
      shouldShowHarvesterNavigation(this.harvesterAvailability.state()),
    ),
  );
  readonly secondaryNavigationItems = computed(() =>
    getDashboardSecondaryNavigationItems({
      section: this.activeSection(),
      page: this.activePage(),
      harvesterAvailable: shouldShowHarvesterNavigation(this.harvesterAvailability.state()),
    }),
  );
  readonly theme = signal<DashboardTheme>('light');
  readonly activePage = this.dashboardRouter.activePage;
  readonly activeSection = this.dashboardRouter.activeSection;
  readonly activeLabel = computed(() => getDashboardActiveLabel({
    section: this.activeSection(),
    page: this.activePage(),
  }));
  readonly historyResource = computed(() => getDashboardHistoryResource(this.activePage()));

  constructor() {
    this.theme.set(this.themePort.readSavedTheme());
    effect(() => this.themePort.apply(this.theme()));
    effect(() => {
      if (!shouldShowHarvesterNavigation(this.harvesterAvailability.state())
        && isHarvesterDependentPage(this.activePage())) {
        this.dashboardRouter.navigateToOverview();
      }
    });
  }

  sectionUrl(section: DashboardSection): string {
    return this.dashboardRouter.sectionUrl(section);
  }

  pageUrl(page: DashboardPage): string {
    return this.dashboardRouter.pageUrl(page);
  }

  setTheme(value: string): void {
    if (!isDashboardTheme(value)) return;
    this.theme.set(value);
    this.themePort.save(value);
  }

  toggleTheme(): void {
    this.setTheme(this.theme() === 'light' ? 'dark' : 'light');
  }

  selectSection(section: DashboardSection): void {
    const selection = selectDashboardSection(section);
    if (isHarvesterDependentPage(selection.page)
      && !shouldShowHarvesterNavigation(this.harvesterAvailability.state())) return;
    this.dashboardRouter.navigateToSection(selection.section);
  }

  isPrimaryTabActive(item: DashboardSectionNavigationItem): boolean {
    return isDashboardPrimaryTabActive({
      section: this.activeSection(),
      page: this.activePage(),
      item,
    });
  }

  selectSubPage(page: DashboardPage): void {
    if (isHarvesterDependentPage(page)
      && !shouldShowHarvesterNavigation(this.harvesterAvailability.state())) return;
    this.dashboardRouter.navigateToPage(page);
  }
}
