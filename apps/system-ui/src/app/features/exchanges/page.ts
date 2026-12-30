import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  OnDestroy,
  OnInit,
  signal,
} from '@angular/core';

import { ExchangesApi } from './api';
import type { ExchangeAccountData } from './contracts';
import {
  filterExchangeAccounts,
  readExchangeBalances,
  readExchangeOpenOrders,
  type ExchangeBalanceRow,
  type ExchangeOpenOrderRow,
} from './view-model';
import { getBrowserStorage } from '../../platform/browser-storage';
import { readFavoriteProviderIds, writeFavoriteProviderIds } from './favorites-storage';

type ConnectionFilter = 'all' | 'connected' | 'disconnected';
type EnvironmentFilter = 'all' | 'testnet' | 'live';

@Component({
  selector: 'app-exchanges',
  standalone: true,
  templateUrl: './page.html',
  styleUrl: './page.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ExchangesComponent implements OnInit, OnDestroy {
  private readonly api = inject(ExchangesApi);
  private releaseConnection: (() => void) | null = null;

  readonly searchQuery = signal('');
  readonly connectionFilter = signal<ConnectionFilter>('all');
  readonly environmentFilter = signal<EnvironmentFilter>('all');
  readonly favoritesOnly = signal(false);
  readonly favoriteProviderIds = signal(new Set(readFavoriteProviderIds(getBrowserStorage())));
  readonly accounts = this.api.accounts;
  readonly liveStatus = this.api.liveStatus;
  readonly loading = this.api.loading;
  readonly errorMessage = this.api.errorMessage;
  readonly lastUpdated = this.api.lastUpdated;
  readonly favoriteCount = computed(() => this.favoriteProviderIds().size);
  readonly visibleAccounts = computed(() => filterExchangeAccounts({
    accounts: this.accounts(),
    searchQuery: this.searchQuery(),
    connectionFilter: this.connectionFilter(),
    environmentFilter: this.environmentFilter(),
    favoritesOnly: this.favoritesOnly(),
    favorites: this.favoriteProviderIds(),
  }));

  ngOnInit(): void {
    this.releaseConnection = this.api.connect();
  }

  ngOnDestroy(): void {
    this.releaseConnection?.();
    this.releaseConnection = null;
  }

  updateSearch(event: Event): void {
    this.searchQuery.set((event.target as HTMLInputElement).value);
  }

  updateConnectionFilter(event: Event): void {
    this.connectionFilter.set((event.target as HTMLSelectElement).value as ConnectionFilter);
  }

  updateEnvironmentFilter(event: Event): void {
    this.environmentFilter.set((event.target as HTMLSelectElement).value as EnvironmentFilter);
  }

  toggleFavoritesOnly(event: Event): void {
    this.favoritesOnly.set((event.target as HTMLInputElement).checked);
  }

  toggleFavorite(providerInstanceId: string): void {
    const nextFavorites = new Set(this.favoriteProviderIds());
    if (nextFavorites.has(providerInstanceId)) nextFavorites.delete(providerInstanceId);
    else nextFavorites.add(providerInstanceId);
    this.favoriteProviderIds.set(nextFavorites);
    writeFavoriteProviderIds(getBrowserStorage(), [...nextFavorites]);
  }

  clearFilters(): void {
    this.searchQuery.set('');
    this.connectionFilter.set('all');
    this.environmentFilter.set('all');
    this.favoritesOnly.set(false);
  }

  refresh(): void {
    this.api.refresh();
  }

  balances(account: ExchangeAccountData): readonly ExchangeBalanceRow[] {
    return readExchangeBalances(account);
  }

  orders(account: ExchangeAccountData): readonly ExchangeOpenOrderRow[] {
    return readExchangeOpenOrders(account);
  }

  updatedAt(): string {
    const value = this.lastUpdated();
    if (!value) return 'Waiting for first snapshot';
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? 'Time unavailable' : date.toLocaleTimeString();
  }
}
