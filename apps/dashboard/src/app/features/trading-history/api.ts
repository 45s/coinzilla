import { HttpClient, HttpParams } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { map, type Observable } from 'rxjs';

import type {
  CommissionRecord,
  FillCommission,
  TradingEnvironment,
  TradingHistoryDetail,
  TradingHistoryMetadata,
  TradingHistoryPage,
  TradingHistoryRecord,
  TradingHistoryResource,
  OrderRecord,
  FillRecord,
  FillDetail,
} from './contracts';

export type {
  CommissionRecord,
  FillCommission,
  TradingEnvironment,
  TradingHistoryDetail,
  TradingHistoryMetadata,
  TradingHistoryPage,
  TradingHistoryRecord,
  TradingHistoryResource,
  OrderRecord,
  FillRecord,
  FillDetail,
  TradingHistoryPagination,
} from './contracts';

interface ApiEnvelope<T> {
  readonly ok: true;
  readonly data: T;
}

interface ListQuery {
  readonly filters?: Readonly<Record<string, string>>;
  readonly limit: number;
  readonly offset: number;
}

@Injectable({ providedIn: 'root' })
export class TradingHistoryApi {
  private readonly http = inject(HttpClient);
  private readonly baseUrl = 'http://127.0.0.1:4201/api/v1/trading';

  getMetadata(): Observable<TradingHistoryMetadata> {
    return this.get<TradingHistoryMetadata>('/metadata');
  }

  createEventSocket(): WebSocket {
    const websocketUrl = this.baseUrl.replace(/^http/, 'ws');
    return new WebSocket(`${websocketUrl}/events`);
  }

  listOrders(query: ListQuery): Observable<TradingHistoryPage<OrderRecord>> {
    return this.list<OrderRecord>('/orders', query);
  }

  getOrder(id: string): Observable<OrderRecord> {
    return this.get<OrderRecord>(`/orders/${encodeURIComponent(id)}`);
  }

  listFills(query: ListQuery): Observable<TradingHistoryPage<FillRecord>> {
    return this.list<FillRecord>('/fills', query);
  }

  getFill(id: string): Observable<FillDetail> {
    return this.get<FillDetail>(`/fills/${encodeURIComponent(id)}`);
  }

  listCommissions(query: ListQuery): Observable<TradingHistoryPage<CommissionRecord>> {
    return this.list<CommissionRecord>('/commissions', query);
  }

  private list<T>(path: string, query: ListQuery): Observable<TradingHistoryPage<T>> {
    let params = new HttpParams()
      .set('limit', query.limit)
      .set('offset', query.offset);
    for (const [key, value] of Object.entries(query.filters ?? {})) {
      if (value) {
        params = params.set(key, value);
      }
    }
    return this.get<TradingHistoryPage<T>>(path, params);
  }

  private get<T>(path: string, params?: HttpParams): Observable<T> {
    return this.http.get<ApiEnvelope<T>>(`${this.baseUrl}${path}`, {
      params,
    }).pipe(map((response) => response.data));
  }
}
