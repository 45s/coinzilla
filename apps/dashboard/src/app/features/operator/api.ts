import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type { Observable } from 'rxjs';

import type { OperatorCommandName, OperatorCommandRequest } from './application/prepare-operator-command';

export type { OperatorCommandRequest } from './application/prepare-operator-command';

export interface OperatorEnvelope<T> {
  readonly ok: true;
  readonly data: T;
}

export type OperatorCommand = OperatorCommandRequest;

@Injectable({ providedIn: 'root' })
export class OperatorApi {
  private readonly http = inject(HttpClient);
  private readonly baseUrl = 'http://127.0.0.1:4201/api/v1/trading/operator';
  private readonly eventsUrl = 'ws://127.0.0.1:4201/api/v1/trading/events';

  createEventSocket(): WebSocket {
    return new WebSocket(this.eventsUrl);
  }

  getStatus(): Observable<OperatorEnvelope<unknown>> {
    return this.http.get<OperatorEnvelope<unknown>>(`${this.baseUrl}/status`);
  }

  getMarkets(): Observable<OperatorEnvelope<unknown>> {
    return this.http.get<OperatorEnvelope<unknown>>(`${this.baseUrl}/markets`);
  }

  getPortfolio(): Observable<OperatorEnvelope<unknown>> {
    return this.http.get<OperatorEnvelope<unknown>>(`${this.baseUrl}/portfolio`);
  }

  getOrders(): Observable<OperatorEnvelope<unknown>> {
    return this.http.get<OperatorEnvelope<unknown>>(`${this.baseUrl}/orders`);
  }

  getBalances(): Observable<OperatorEnvelope<unknown>> {
    return this.http.get<OperatorEnvelope<unknown>>(`${this.baseUrl}/balances`);
  }

  execute(command: OperatorCommandRequest): Observable<OperatorEnvelope<unknown>> {
    return this.http.post<OperatorEnvelope<unknown>>(`${this.baseUrl}/commands`, command);
  }
}
