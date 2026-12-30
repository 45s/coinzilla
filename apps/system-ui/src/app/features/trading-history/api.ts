import { HttpClient, HttpParams } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom, map } from 'rxjs';

import type { TradingHistoryRecordGateway, TradingHistoryRecordQuery } from './application/record-loader';
import type {
  CommissionRecord,
  FillDetail,
  FillRecord,
  OrderRecord,
  TradingHistoryDetail,
  TradingHistoryMetadata,
  TradingHistoryPage,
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
  TradingHistoryPagination,
  OrderRecord,
  FillRecord,
  FillDetail,
} from './contracts';

interface ApiEnvelope<T> {
  readonly ok: true;
  readonly data: T;
}

type ListQuery = Pick<TradingHistoryRecordQuery, 'filters' | 'limit' | 'offset'>;

@Injectable({ providedIn: 'root' })
export class TradingHistoryApi implements TradingHistoryRecordGateway {
  private readonly http = inject(HttpClient);
  private readonly baseUrl = 'http://127.0.0.1:4201/api/v1/trading';

  getMetadata(): Promise<TradingHistoryMetadata> {
    return this.get<TradingHistoryMetadata>('/metadata');
  }

  createEventSocket(): WebSocket {
    const websocketUrl = this.baseUrl.replace(/^http/, 'ws');
    return new WebSocket(`${websocketUrl}/events`);
  }

  listOrders(query: TradingHistoryRecordQuery): Promise<TradingHistoryPage<OrderRecord>> {
    return this.list<OrderRecord>('/orders', query);
  }

  getOrder(id: string): Promise<OrderRecord> {
    return this.get<OrderRecord>(`/orders/${encodeURIComponent(id)}`);
  }

  listFills(query: TradingHistoryRecordQuery): Promise<TradingHistoryPage<FillRecord>> {
    return this.list<FillRecord>('/fills', query);
  }

  getFill(id: string): Promise<FillDetail> {
    return this.get<FillDetail>(`/fills/${encodeURIComponent(id)}`);
  }

  listCommissions(query: TradingHistoryRecordQuery): Promise<TradingHistoryPage<CommissionRecord>> {
    return this.list<CommissionRecord>('/commissions', query);
  }

  private list<T>(path: string, query: ListQuery): Promise<TradingHistoryPage<T>> {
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

  private get<T>(path: string, params?: HttpParams): Promise<T> {
    return firstValueFrom(this.http.get<ApiEnvelope<T>>(`${this.baseUrl}${path}`, {
      params,
    }).pipe(map((response) => response.data)));
  }
}
