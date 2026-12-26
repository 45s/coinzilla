import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom, type Observable } from 'rxjs';

import { loadOperatorWorkspace, type OperatorWorkspaceSnapshot } from './application/load-operator-workspace';
import type { OperatorCommandGateway } from './application/submit-operator-command';
import type { OperatorCommandRequest } from './application/prepare-operator-command';
import type { OperatorEnvelope } from './contracts';

export type { OperatorCommandRequest } from './application/prepare-operator-command';

export type { OperatorEnvelope } from './contracts';

export type OperatorCommand = OperatorCommandRequest;

@Injectable({ providedIn: 'root' })
export class OperatorApi implements OperatorCommandGateway {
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

  loadStatusSnapshot(): Promise<OperatorEnvelope<unknown>> {
    return firstValueFrom(this.getStatus());
  }

  loadWorkspace(): Promise<OperatorWorkspaceSnapshot> {
    return loadOperatorWorkspace({
      gateway: {
        loadStatus: () => this.loadStatusSnapshot(),
        loadMarkets: () => firstValueFrom(this.getMarkets()),
        loadPortfolio: () => firstValueFrom(this.getPortfolio()),
        loadOrders: () => firstValueFrom(this.getOrders()),
        loadBalances: () => firstValueFrom(this.getBalances()),
      },
    });
  }

  executeCommand(command: OperatorCommandRequest): Promise<OperatorEnvelope<unknown>> {
    return firstValueFrom(this.execute(command));
  }

  execute(command: OperatorCommandRequest): Observable<OperatorEnvelope<unknown>> {
    return this.http.post<OperatorEnvelope<unknown>>(`${this.baseUrl}/commands`, command);
  }
}
