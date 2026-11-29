import { DOCUMENT } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  signal,
  type OnInit,
} from '@angular/core';
import { firstValueFrom } from 'rxjs';

import {
  MarketScreenerApi,
  type MarketSource,
  type MarketScreenerRow,
} from './api';
import { createBrowserScreenerPreferences } from './preferences-storage';
import {
  applyScreenerPreset,
  countActiveScreenerFilters,
  reconcileMarketMovementFilter,
  createScreenerPreset,
  filterMarketRows,
  labelsForMarket,
  prepareMarketLabel,
  removeMarketLabel,
  toggleMarketLabelAssignment,
  upsertScreenerPreset,
  type MarketLabel,
  type MarketMovementFilter,
  type MarketMovementWindow,
  type ScreenerPreset,
} from './model';

@Component({
  selector: 'app-market-screener',
  standalone: true,
  templateUrl: './page.html',
  styleUrl: './page.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MarketScreenerComponent implements OnInit {
  private readonly api = inject(MarketScreenerApi);
  private readonly document = inject(DOCUMENT);
  private readonly preferences = createBrowserScreenerPreferences({ document: this.document });
  private readonly savedPreferences = this.preferences.readPreferences();

  readonly selectedSource = signal<MarketSource>('bitunix-futures');
  readonly snapshot = this.api.bitunixFuturesSnapshot;
  readonly loading = signal(false);
  readonly errorMessage = signal<string | null>(null);
  readonly searchQuery = signal('');
  readonly favoritesOnly = signal(false);
  readonly movementFilter = signal<MarketMovementFilter>('all');
  readonly movementWindow = signal<MarketMovementWindow>('change24h');
  readonly favoriteSymbols = signal<ReadonlySet<string>>(
    new Set(this.preferences.readFavorites('bitunix-futures')),
  );
  readonly labels = signal<readonly MarketLabel[]>(this.savedPreferences.labels);
  readonly marketLabels = signal<Readonly<Record<string, readonly string[]>>>(this.savedPreferences.marketLabels);
  readonly newLabelName = signal('');
  readonly newLabelColor = signal('#4f9de8');
  readonly selectedLabels = signal<ReadonlySet<string>>(new Set<string>());
  readonly minPrice = signal('');
  readonly maxPrice = signal('');
  readonly minVolume = signal('');
  readonly maxVolume = signal('');
  readonly minChange = signal('');
  readonly maxChange = signal('');
  readonly presetName = signal('');
  readonly presets = signal<readonly ScreenerPreset[]>(this.preferences.readPresets());
  readonly markets = computed(() => this.snapshot()?.markets ?? []);
  readonly hasAnyNativeMovement = computed(() => this.markets().some((market) =>
    market.change5m !== null || market.change1h !== null
      || market.change4h !== null || market.change24h !== null,
  ));
  readonly hasNativeMovementForSelectedWindow = computed(() => this.markets().some(
    (market) => market[this.movementWindow()] !== null,
  ));
  readonly visibleMarkets = computed(() => filterMarketRows({
    markets: this.markets(),
    searchQuery: this.searchQuery(),
    favorites: this.favoriteSymbols(),
    favoritesOnly: this.favoritesOnly(),
    selectedLabels: this.selectedLabels(),
    marketLabels: this.marketLabels(),
    movementFilter: this.movementFilter(),
    movementWindow: this.movementWindow(),
    minChange: this.minChange(),
    maxChange: this.maxChange(),
    minPrice: this.minPrice(),
    maxPrice: this.maxPrice(),
    minVolume: this.minVolume(),
    maxVolume: this.maxVolume(),
  }));
  readonly activeFilterCount = computed(() => countActiveScreenerFilters({
    selectedLabelCount: this.selectedLabels().size,
    searchQuery: this.searchQuery(),
    favoritesOnly: this.favoritesOnly(),
    movementFilter: this.movementFilter(),
    minPrice: this.minPrice(),
    maxPrice: this.maxPrice(),
    minVolume: this.minVolume(),
    maxVolume: this.maxVolume(),
    minChange: this.minChange(),
    maxChange: this.maxChange(),
  }));
  readonly updatedAt = computed(() => {
    const value = this.snapshot()?.observedAt;
    if (!value) return 'Not yet loaded';
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? 'Time unavailable' : date.toLocaleTimeString();
  });

  ngOnInit(): void {
    if (this.snapshot() === null) void this.refresh();
  }

  async refresh(): Promise<void> {
    if (this.selectedSource() !== 'bitunix-futures') {
      this.errorMessage.set('This market source is not implemented yet.');
      return;
    }
    this.loading.set(true);
    this.errorMessage.set(null);
    try {
      this.api.bitunixFuturesSnapshot.set(await firstValueFrom(this.api.getBitunixFuturesMarkets()));
    } catch (error) {
      this.errorMessage.set(this.requestErrorMessage(error));
    } finally {
      this.loading.set(false);
    }
  }

  updateSearch(event: Event): void {
    this.searchQuery.set((event.target as HTMLInputElement).value);
  }

  updateFavoritesOnly(event: Event): void {
    this.favoritesOnly.set((event.target as HTMLInputElement).checked);
  }

  updateMovementFilter(event: Event): void {
    this.movementFilter.set((event.target as HTMLSelectElement).value as MarketMovementFilter);
  }

  updateMovementWindow(event: Event): void {
    const nextWindow = (event.target as HTMLSelectElement).value as MarketMovementWindow;
    this.movementWindow.set(nextWindow);
    this.movementFilter.set(reconcileMarketMovementFilter({
      currentFilter: this.movementFilter(),
      movementWindow: nextWindow,
      markets: this.markets(),
    }));
  }

  toggleFilterLabel(labelId: string): void {
    this.selectedLabels.update((selected) => {
      const next = new Set(selected);
      if (next.has(labelId)) next.delete(labelId);
      else next.add(labelId);
      return next;
    });
  }

  selectAllLabels(): void {
    this.selectedLabels.set(new Set(this.labels().map((label) => label.id)));
  }

  clearSelectedLabels(): void {
    this.selectedLabels.set(new Set<string>());
  }

  clearAllFilters(): void {
    this.searchQuery.set('');
    this.favoritesOnly.set(false);
    this.movementFilter.set('all');
    this.movementWindow.set('change24h');
    this.clearSelectedLabels();
    this.minPrice.set('');
    this.maxPrice.set('');
    this.minVolume.set('');
    this.maxVolume.set('');
    this.minChange.set('');
    this.maxChange.set('');
  }

  updateRange(event: Event, field: 'minPrice' | 'maxPrice' | 'minVolume' | 'maxVolume' | 'minChange' | 'maxChange'): void {
    this[field].set((event.target as HTMLInputElement).value);
  }

  updateNewLabelName(event: Event): void {
    this.newLabelName.set((event.target as HTMLInputElement).value);
  }

  updateNewLabelColor(event: Event): void {
    this.newLabelColor.set((event.target as HTMLInputElement).value);
  }

  addLabel(): void {
    const prepared = prepareMarketLabel({
      name: this.newLabelName(),
      color: this.newLabelColor(),
      existingLabels: this.labels(),
    });
    if (!prepared) return;
    const label = {
      id: `label-${Date.now()}-${prepared.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
      ...prepared,
    };
    this.labels.update((labels) => [...labels, label]);
    this.newLabelName.set('');
    this.persistPreferences();
  }

  updateLabelColor(labelId: string, event: Event): void {
    const color = (event.target as HTMLInputElement).value;
    this.labels.update((labels) => labels.map((label) =>
      label.id === labelId ? { ...label, color } : label,
    ));
    this.persistPreferences();
  }

  removeLabel(labelId: string): void {
    const next = removeMarketLabel({
      labelId,
      labels: this.labels(),
      marketLabels: this.marketLabels(),
      selectedLabels: this.selectedLabels(),
    });
    this.labels.set(next.labels);
    this.marketLabels.set(next.marketLabels);
    this.selectedLabels.set(next.selectedLabels);
    this.persistPreferences();
  }

  toggleMarketLabel(symbol: string, labelId: string, event: Event): void {
    this.marketLabels.set(toggleMarketLabelAssignment({
      symbol,
      labelId,
      checked: (event.target as HTMLInputElement).checked,
      marketLabels: this.marketLabels(),
    }));
    this.persistPreferences();
  }

  isMarketLabelAssigned(symbol: string, labelId: string): boolean {
    return (this.marketLabels()[symbol] ?? []).includes(labelId);
  }

  labelsForMarket(symbol: string): readonly MarketLabel[] {
    return labelsForMarket({
      symbol,
      labels: this.labels(),
      marketLabels: this.marketLabels(),
    });
  }

  savePreset(): void {
    const preset = createScreenerPreset({
      name: this.presetName(),
      filters: {
        searchQuery: this.searchQuery(),
        favoritesOnly: this.favoritesOnly(),
        movementFilter: this.movementFilter(),
        movementWindow: this.movementWindow(),
        selectedLabels: [...this.selectedLabels()],
        minPrice: this.minPrice(),
        maxPrice: this.maxPrice(),
        minVolume: this.minVolume(),
        maxVolume: this.maxVolume(),
        minChange: this.minChange(),
        maxChange: this.maxChange(),
      },
    });
    if (!preset) return;
    this.presets.update((presets) => upsertScreenerPreset({ presets, preset }));
    this.preferences.writePresets(this.presets());
    this.presetName.set('');
  }

  loadPreset(event: Event): void {
    const name = (event.target as HTMLSelectElement).value;
    const preset = this.presets().find((item) => item.name === name);
    if (!preset) return;
    const filters = applyScreenerPreset({ preset });
    this.searchQuery.set(filters.searchQuery);
    this.favoritesOnly.set(filters.favoritesOnly);
    this.movementFilter.set(filters.movementFilter);
    this.movementWindow.set(filters.movementWindow);
    this.selectedLabels.set(new Set(filters.selectedLabels));
    this.minPrice.set(filters.minPrice);
    this.maxPrice.set(filters.maxPrice);
    this.minVolume.set(filters.minVolume);
    this.maxVolume.set(filters.maxVolume);
    this.minChange.set(filters.minChange);
    this.maxChange.set(filters.maxChange);
  }

  toggleFavorite(symbol: string): void {
    const next = new Set(this.favoriteSymbols());
    if (next.has(symbol)) next.delete(symbol);
    else next.add(symbol);
    this.favoriteSymbols.set(next);
    this.preferences.writeFavorites(this.selectedSource(), [...next]);
  }

  isFavorite(symbol: string): boolean {
    return this.favoriteSymbols().has(symbol);
  }

  displayValue(value: string | null | undefined): string {
    return value ?? 'N/A';
  }

  movementValue(value: string | null): string {
    return value === null ? 'N/A' : `${value}%`;
  }

  trackBySymbol(_index: number, market: MarketScreenerRow): string {
    return market.symbol;
  }

  private persistPreferences(): void {
    this.preferences.writePreferences({
      labels: this.labels(),
      marketLabels: this.marketLabels(),
    });
  }

  private requestErrorMessage(error: unknown): string {
    if (error instanceof HttpErrorResponse && error.status === 0) {
      return 'Harvester API is unavailable. Start Harvester and keep its local API enabled.';
    }
    if (error instanceof HttpErrorResponse) {
      return `Market data request failed (HTTP ${error.status}). Try refreshing.`;
    }
    return 'Market data could not be loaded. Check the Harvester API logs.';
  }
}
