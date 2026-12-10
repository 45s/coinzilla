import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ScenarioRunnerApi } from './api';
import type { ScenarioCatalogEntry } from './application';
import type { ScenarioRunRecord } from './core/run-contract';

const API_BASE = 'http://127.0.0.1:4201/api/v1/scenario-runner';
const catalogEntry: Omit<ScenarioCatalogEntry, 'catalogKey' | 'registrationId' | 'strategyKey' | 'strategyName'> = {
  id: 'example-scenario',
  name: 'Example scenario',
  nextScenarioId: 'example-next-scenario',
  nextScenarioIds: ['example-partial-scenario'],
  layer: 'application',
  status: 'PUBLISHED',
  executionStatus: 'EXECUTABLE',
  executable: true,
  inputSchema: { type: 'object', required: [], additionalProperties: false, properties: {} },
  defaultInput: {},
  given: { portfolio: { quantity: '2.5' } },
  when: [{ type: 'BUY_FILL', quantity: '1.25' }],
  then: { portfolio: { quantity: '3.75' } },
  mustNot: ['live order'],
  graph: { startNodeId: 'start', maxTransitions: 1, nodes: [{ id: 'start', kind: 'STATE' }, { id: 'done', kind: 'TERMINAL' }], transitions: [{ id: 'advance', from: 'start', to: 'done', eventType: 'MARKET_TICK' }] },
};
const runRecord: ScenarioRunRecord = {
  runId: 'run/1',
  registrationId: 'legacy-position-reducer',
  scenarioId: catalogEntry.id,
  status: 'Completed',
  createdAt: '2026-11-27T00:00:00Z',
  updatedAt: '2026-11-27T00:00:01Z',
  startedAt: '2026-11-27T00:00:00Z',
  completedAt: '2026-11-27T00:00:01Z',
  input: {},
  output: {
    trace: [{ id: 'step-1', kind: 'event', label: 'Accepted' }],
    assertions: [{ id: 'assertion-1', passed: true }],
  },
  diagnostics: [],
  transitions: [{ status: 'Completed', at: '2026-11-27T00:00:01Z' }],
};
const transportRunRecord = (() => {
  const { registrationId, ...record } = runRecord;
  return { ...record, strategyId: registrationId };
})();

describe('ScenarioRunnerApi HTTP gateway', () => {
  let api: ScenarioRunnerApi;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    api = TestBed.inject(ScenarioRunnerApi);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('flattens the server catalogue and keeps its routing identifier opaque', async () => {
    const response = api.loadCatalog();
    const request = http.expectOne(`${API_BASE}/catalog`);

    expect(request.request.method).toBe('GET');
    request.flush({ ok: true, data: [{ strategyId: 'legacy-position-reducer', strategyKey: 'LPR', strategyName: 'Legacy Position Reducer', scenarios: [catalogEntry] }] });

    await expect(response).resolves.toEqual([{
      ...catalogEntry,
      registrationId: 'legacy-position-reducer',
      strategyKey: 'LPR',
      strategyName: 'Legacy Position Reducer',
      catalogKey: '["legacy-position-reducer","example-scenario"]',
    }]);
  });

  it('normalizes authoritative run history without exposing backend routing terminology', async () => {
    const response = api.loadHistory();
    const request = http.expectOne(`${API_BASE}/runs`);

    expect(request.request.method).toBe('GET');
    request.flush({ ok: true, data: [transportRunRecord] });

    await expect(response).resolves.toEqual([runRecord]);
  });

  it('rejects every DSR mutation request without issuing HTTP calls', async () => {
    await expect(api.submit({
      registrationId: 'legacy-position-reducer',
      scenarioId: 'scenario-one',
      input: {},
    })).rejects.toThrow('DSR is read-only');
    await expect(api.cancel('run-1')).rejects.toThrow('DSR is read-only');
    await expect(api.replay('run-1')).rejects.toThrow('DSR is read-only');
    http.expectNone(() => true);
  });

  it('loads run status using an encoded run identifier', async () => {
    const response = api.getRun('run/1');
    const request = http.expectOne(`${API_BASE}/runs/run%2F1`);

    expect(request.request.method).toBe('GET');
    request.flush({ ok: true, data: transportRunRecord });

    await expect(response).resolves.toEqual(runRecord);
  });


});
