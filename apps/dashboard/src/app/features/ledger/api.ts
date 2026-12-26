import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom, map } from 'rxjs';

import type {
  LedgerSnapshot,
  LedgerStorageStatus,
  LedgerSyncStartResult,
  LedgerSyncStatus,
} from './contracts';
import type { ExchangeAccountPositions } from '../exchanges/contracts';
import type { BinancePositionGateway, LedgerGateway } from './application/ports';

interface ApiEnvelope<T> {
  readonly ok: true;
  readonly data: T;
}

@Injectable({ providedIn: 'root' })
export class LedgerApi implements LedgerGateway, BinancePositionGateway {
  private readonly http = inject(HttpClient);
  private readonly baseUrl = 'http://127.0.0.1:4201/api/v1/trading/ledger';

  getBinancePositions(
    providerInstanceId: string,
    { forceRefresh = false }: { readonly forceRefresh?: boolean } = {},
  ): Promise<ExchangeAccountPositions> {
    const encodedId = encodeURIComponent(providerInstanceId);
    const refreshQuery = forceRefresh ? '?refresh=true' : '';
    return firstValueFrom(this.http.get<ApiEnvelope<ExchangeAccountPositions>>(
      `http://127.0.0.1:4201/api/v1/exchanges/accounts/${encodedId}/positions${refreshQuery}`,
    ).pipe(map((response) => response.data)));
  }

  getSnapshot(): Promise<LedgerSnapshot> {
    return this.get<LedgerSnapshot>('');
  }

  getStorageStatus(): Promise<LedgerStorageStatus> {
    return this.get<LedgerStorageStatus>('/storage-status');
  }

  startSynchronization({ rebuild = false }: { readonly rebuild?: boolean } = {}): Promise<readonly LedgerSyncStartResult[]> {
    const route = rebuild ? '/rebuild' : '/sync';
    return firstValueFrom(this.http.post<ApiEnvelope<readonly LedgerSyncStartResult[]>>(
      `${this.baseUrl}${route}`,
      {},
    ).pipe(map((response) => response.data)));
  }

  getSynchronizationStatuses(): Promise<readonly LedgerSyncStatus[]> {
    return this.get<readonly LedgerSyncStatus[]>('/sync-status');
  }

  private get<T>(path: string): Promise<T> {
    return firstValueFrom(this.http.get<ApiEnvelope<T>>(`${this.baseUrl}${path}`)
      .pipe(map((response) => response.data)));
  }
}
