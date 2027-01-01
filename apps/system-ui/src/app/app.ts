import { DOCUMENT } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, effect, inject, signal } from '@angular/core';
import { RouterLink, RouterOutlet } from '@angular/router';

import {
  SYSTEM_UI_NAVIGATION_ITEMS,
  getSystemUiActiveLabel,
  getSystemUiHistoryResource,
  getSystemUiSecondaryNavigationItems,
  getSystemUiTertiaryNavigationItems,
  getSystemUiSectionNavigationItems,
  isSystemUiPrimaryTabActive,
  isSystemUiSecondaryTabActive,
  isSystemUiTheme,
  selectSystemUiSection,
  type SystemUiPage,
  type SystemUiSection,
  type SystemUiSectionNavigationItem,
  type SystemUiTheme,
} from './app-model';
import { OverviewComponent } from './features/overview/overview';
import { TradingHistoryComponent } from './features/trading-history/page';
import { OperatorComponent } from './features/operator/page';
import { MarketScreenerComponent } from './features/market-screener/page';
import { TradingComponent } from './features/trading/page';
import { DemoCandlestickChartComponent } from './features/trading/candlestick-chart';
import { ExchangesComponent } from './features/exchanges/page';
import { OpenOrdersComponent } from './features/open-orders/page';
import { BotsComponent } from './features/bots/page';
import { GitHubPullRequestsComponent } from './features/github-prs/page';
import { ScenarioRunnerComponent } from './features/scenario-runner/page';
import { LedgerComponent } from './features/ledger/page';
import { YouTubeManagerComponent } from './features/youtube-manager/page';
import { createBrowserSystemUiThemePort } from './platform/system-ui-theme';
import { SystemUiRouterAdapter } from './platform/system-ui-router';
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
    DemoCandlestickChartComponent,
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
  private readonly themePort = createBrowserSystemUiThemePort(inject(DOCUMENT));
  private readonly harvesterAvailability = inject(HarvesterAvailabilityService);
  private readonly systemUiRouter = inject(SystemUiRouterAdapter);

  readonly navigationItems = computed(() => shouldShowHarvesterNavigation(this.harvesterAvailability.state())
    ? SYSTEM_UI_NAVIGATION_ITEMS
    : SYSTEM_UI_NAVIGATION_ITEMS.filter((item) => item.section === 'trading' || item.section === 'github'));

  readonly sectionNavigationItems = computed(() =>
    getSystemUiSectionNavigationItems(
      this.activeSection(),
      shouldShowHarvesterNavigation(this.harvesterAvailability.state()),
    ),
  );
  readonly secondaryNavigationItems = computed(() =>
    getSystemUiSecondaryNavigationItems({
      section: this.activeSection(),
      page: this.activePage(),
      harvesterAvailable: shouldShowHarvesterNavigation(this.harvesterAvailability.state()),
    }),
  );
  readonly tertiaryNavigationItems = computed(() => getSystemUiTertiaryNavigationItems(this.activePage()));
  readonly theme = signal<SystemUiTheme>('light');
  readonly activePage = this.systemUiRouter.activePage;
  readonly activeSection = this.systemUiRouter.activeSection;
  readonly activeLabel = computed(() => getSystemUiActiveLabel({
    section: this.activeSection(),
    page: this.activePage(),
  }));
  readonly historyResource = computed(() => getSystemUiHistoryResource(this.activePage()));

  constructor() {
    this.theme.set(this.themePort.readSavedTheme());
    effect(() => this.themePort.apply(this.theme()));
    effect(() => {
      if (this.harvesterAvailability.state() === 'unavailable'
        && isHarvesterDependentPage(this.activePage())) {
        this.systemUiRouter.navigateToOverview();
      }
    });
  }

  sectionUrl(section: SystemUiSection): string {
    return this.systemUiRouter.sectionUrl(section);
  }

  pageUrl(page: SystemUiPage): string {
    return this.systemUiRouter.pageUrl(page);
  }

  setTheme(value: string): void {
    if (!isSystemUiTheme(value)) return;
    this.theme.set(value);
    this.themePort.save(value);
  }

  toggleTheme(): void {
    this.setTheme(this.theme() === 'light' ? 'dark' : 'light');
  }

  selectSection(section: SystemUiSection): void {
    const selection = selectSystemUiSection(section);
    if (isHarvesterDependentPage(selection.page)
      && !shouldShowHarvesterNavigation(this.harvesterAvailability.state())) return;
    this.systemUiRouter.navigateToSection(selection.section);
  }

  isPrimaryTabActive(item: SystemUiSectionNavigationItem): boolean {
    return isSystemUiPrimaryTabActive({
      section: this.activeSection(),
      page: this.activePage(),
      item,
    });
  }

  isSecondaryTabActive(item: { readonly label: string; readonly page: SystemUiPage }): boolean {
    return isSystemUiSecondaryTabActive(this.activePage(), item);
  }

  selectSubPage(page: SystemUiPage): void {
    if (isHarvesterDependentPage(page)
      && !shouldShowHarvesterNavigation(this.harvesterAvailability.state())) return;
    this.systemUiRouter.navigateToPage(page);
  }
}
