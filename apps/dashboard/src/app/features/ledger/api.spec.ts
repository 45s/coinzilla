import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { LedgerSnapshot, LedgerStorageStatus, LedgerSyncStatus } from './contracts';
import { LedgerApi } from './api';

describe('LedgerApi', () => {
  let api: LedgerApi;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
      ],
    });
    api = TestBed.inject(LedgerApi);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    http.verify();
    TestBed.resetTestingModule();
  });

  it('loads the versioned Harvester snapshot without changing exact decimal strings', async () => {
    const snapshot: LedgerSnapshot = {
      marketSummaries: [],
      positions: [],
      executions: [],
      syncStatuses: [],
    };
    const result = api.getSnapshot();
    const request = http.expectOne('http://127.0.0.1:4201/api/v1/trading/ledger');
    expect(request.request.method).toBe('GET');
    expect(request.request.headers.has('Authorization')).toBe(false);
    request.flush({
      ok: true,
      data: snapshot,
    });

    await expect(result).resolves.toEqual(snapshot);
  });

  it('starts one explicit history synchronization through Harvester', async () => {
    const result = api.startSynchronization();
    const request = http.expectOne('http://127.0.0.1:4201/api/v1/trading/ledger/sync');
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual({});
    expect(request.request.headers.has('Authorization')).toBe(false);
    request.flush({
      ok: true,
      data: [{
        status: 'running',
        runId: 'run-1',
        environment: 'testnet',
        providerIdentity: {
          providerType: 'binance',
          providerInstanceId: 'binance-primary',
          accountId: 'account-one',
        },
      }],
    });

    await expect(result).resolves.toMatchObject([{ status: 'running', runId: 'run-1' }]);
  });

  it('loads durable synchronization statuses separately from execution projections', async () => {
    const statuses: readonly LedgerSyncStatus[] = [];
    const result = api.getSynchronizationStatuses();
    const request = http.expectOne('http://127.0.0.1:4201/api/v1/trading/ledger/sync-status');
    expect(request.request.method).toBe('GET');
    request.flush({
      ok: true,
      data: statuses,
    });

    await expect(result).resolves.toEqual(statuses);
  });
});


describe('LedgerApi storage diagnostics', () => {
  let api: LedgerApi;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    api = TestBed.inject(LedgerApi);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    http.verify();
    TestBed.resetTestingModule();
  });

  it('loads MongoDB health independently from account synchronization', async () => {
    const status: LedgerStorageStatus = {
      state: 'connected',
      configured: true,
      databaseName: 'coinzilla_ledger',
      checkedAt: '2026-11-30T10:00:00.000Z',
      latencyMs: 9,
      collections: { executions: true, orders: false, syncCursors: true, syncStatuses: true },
      errorCode: null,
    };
    const result = api.getStorageStatus();
    const request = http.expectOne('http://127.0.0.1:4201/api/v1/trading/ledger/storage-status');
    expect(request.request.method).toBe('GET');
    request.flush({ ok: true, data: status });

    await expect(result).resolves.toEqual(status);
  });
});
