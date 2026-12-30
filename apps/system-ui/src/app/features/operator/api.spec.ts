import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createOperatorCommandRequest } from './application/prepare-operator-command';
import { OperatorApi } from './api';

const BASE_URL = 'http://127.0.0.1:4201/api/v1/trading/operator';

describe('OperatorApi infrastructure adapter', () => {
  let api: OperatorApi;
  let http: HttpTestingController;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    }).compileComponents();
    api = TestBed.inject(OperatorApi);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    http.verify();
  });

  it('loads all workspace resources concurrently and unwraps their envelopes', async () => {
    const workspace = api.loadWorkspace();
    const requests = http.match(() => true);

    expect(requests).toHaveLength(5);
    const flush = (path: string, data: unknown): void => {
      const request = requests.find((candidate) => candidate.request.url.endsWith(path));
      if (!request) {
        throw new Error(`Missing Operator API request: ${path}`);
      }
      expect(request.request.method).toBe('GET');
      request.flush({ ok: true, data });
    };

    const status = { tradingEnabled: true };
    const markets = { markets: [{ symbol: 'BTCUSDT', enabled: true }] };
    const portfolio = { positions: [] };
    const orders = { orders: [] };
    const balances = { balances: [] };
    flush('/status', status);
    flush('/markets', markets);
    flush('/portfolio', portfolio);
    flush('/orders', orders);
    flush('/balances', balances);

    await expect(workspace).resolves.toEqual({
      status,
      markets,
      positions: portfolio,
      orders,
      balances,
    });
  });

  it('submits a command through the Promise-based gateway and unwraps its response', async () => {
    const command = createOperatorCommandRequest({
      command: 'pause',
      symbol: 'BTCUSDT',
      requestId: 'request-1',
    });
    const response = api.executeCommand(command);
    const request = http.expectOne(`${BASE_URL}/commands`);

    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual(command);
    request.flush({ ok: true, data: { accepted: true } });

    await expect(response).resolves.toEqual({ ok: true, data: { accepted: true } });
  });
});
