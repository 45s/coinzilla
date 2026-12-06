import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ScenarioRunnerApi } from './api';
import type { ScenarioCatalogEntry } from './application';
import type { ScenarioRunRecord } from './core/run-contract';

const API_BASE = 'http://127.0.0.1:4201/api/v1/scenario-runner';
const catalogEntry: Omit<ScenarioCatalogEntry, 'catalogKey' | 'registrationId'> = {
  id: 'example-scenario',
  name: 'Example scenario',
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
  registrationId: 'opaque-registration',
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

const profileRecord = {
  profileId: 'profile-1',
  name: 'Market tick',
  registrationId: 'opaque-registration',
  scenarioId: catalogEntry.id,
  input: { symbol: 'BTCUSDT' },
  replaySequence: [{ transitionId: 'advance', event: { type: 'MARKET_TICK', price: '2' } }],
  currentNodeId: 'done',
  updatedAt: '2026-12-05T12:00:00Z',
};
const transportProfileRecord = (() => {
  const { registrationId, ...profile } = profileRecord;
  return { ...profile, strategyId: registrationId };
})();

const graphRecord = {
  graphId: 'graph-1',
  name: 'Concurrent order lifecycle',
  registrationId: 'opaque-registration',
  scenarioId: catalogEntry.id,
  graph: catalogEntry.graph!,
  updatedAt: '2026-12-05T12:00:00Z',
};
const transportGraphRecord = (() => {
  const { registrationId, ...graph } = graphRecord;
  return { ...graph, strategyId: registrationId };
})();
const sessionRecord = {
  sessionId: 'session-1',
  registrationId: 'opaque-registration',
  scenarioId: catalogEntry.id,
  input: { symbol: 'BTCUSDT' },
  graph: catalogEntry.graph!,
  replaySequence: [],
  currentNodeId: 'start',
  status: 'READY',
  latestRunId: null,
  latestRunStatus: null,
  diagnostics: [],
  createdAt: '2026-12-05T12:00:00Z',
  updatedAt: '2026-12-05T12:00:00Z',
};
const transportSessionRecord = (() => {
  const { registrationId, ...session } = sessionRecord;
  return { ...session, strategyId: registrationId };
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
    request.flush({ ok: true, data: [{ strategyId: 'opaque-registration', strategyName: 'Backend label', scenarios: [catalogEntry] }] });

    await expect(response).resolves.toEqual([{
      ...catalogEntry,
      registrationId: 'opaque-registration',
      catalogKey: '["opaque-registration","example-scenario"]',
    }]);
  });

  it('translates the internal opaque registration token to the existing API DTO field', async () => {
    const response = api.submit({
      registrationId: 'opaque-registration',
      scenarioId: runRecord.scenarioId,
      input: { value: 'x' },
      execution: { mode: 'graph', replaySequence: [], nextStep: { transitionId: 'advance', event: { type: 'MARKET_TICK', price: '2' } } },
    });
    const request = http.expectOne(`${API_BASE}/runs`);

    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual({
      strategyId: 'opaque-registration',
      scenarioId: runRecord.scenarioId,
      input: { value: 'x' },
      execution: { mode: 'graph', replaySequence: [], nextStep: { transitionId: 'advance', event: { type: 'MARKET_TICK', price: '2' } } },
    });
    request.flush({ ok: true, data: transportRunRecord });

    await expect(response).resolves.toEqual(runRecord);
  });

  it('normalizes authoritative run history without exposing backend routing terminology', async () => {
    const response = api.loadHistory();
    const request = http.expectOne(`${API_BASE}/runs`);

    expect(request.request.method).toBe('GET');
    request.flush({ ok: true, data: [transportRunRecord] });

    await expect(response).resolves.toEqual([runRecord]);
  });

  it('loads run status using an encoded run identifier', async () => {
    const response = api.getRun('run/1');
    const request = http.expectOne(`${API_BASE}/runs/run%2F1`);

    expect(request.request.method).toBe('GET');
    request.flush({ ok: true, data: transportRunRecord });

    await expect(response).resolves.toEqual(runRecord);
  });

  it('requests cancellation and leaves terminal-state confirmation to status refresh', async () => {
    const response = api.cancel('run/1');
    const request = http.expectOne(`${API_BASE}/runs/run%2F1/cancel`);

    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual({});
    request.flush({ ok: true, data: { runId: 'run/1', accepted: true } });

    await expect(response).resolves.toEqual({ runId: 'run/1', accepted: true });
  });

  it('polls run details until Harvester returns a terminal status', async () => {
    const result = api.waitForRun({ runId: 'run-1', timeoutMs: 5_000, pollIntervalMs: 0 });
    const first = http.expectOne(`${API_BASE}/runs/run-1`);
    first.flush({ ok: true, data: { ...transportRunRecord, runId: 'run-1', status: 'Running' } });
    const second = await vi.waitFor(() => http.expectOne(`${API_BASE}/runs/run-1`));
    second.flush({ ok: true, data: { ...transportRunRecord, runId: 'run-1' } });
    await expect(result).resolves.toMatchObject({ runId: 'run-1', status: 'Completed' });
  });

  it('lists, reads, creates, updates and deletes reusable graphs through the workspace API', async () => {
    const listResponse = api.listGraphs();
    const listRequest = http.expectOne(`${API_BASE}/graphs`);
    expect(listRequest.request.method).toBe('GET');
    listRequest.flush({ ok: true, data: [transportGraphRecord] });
    await expect(listResponse).resolves.toEqual([graphRecord]);

    const getResponse = api.getGraph('graph/1');
    const getRequest = http.expectOne(`${API_BASE}/graphs/graph%2F1`);
    expect(getRequest.request.method).toBe('GET');
    getRequest.flush({ ok: true, data: transportGraphRecord });
    await expect(getResponse).resolves.toEqual(graphRecord);

    const createResponse = api.saveGraph({
      name: graphRecord.name,
      registrationId: graphRecord.registrationId,
      scenarioId: graphRecord.scenarioId,
      graph: graphRecord.graph,
    });
    const createRequest = http.expectOne(`${API_BASE}/graphs`);
    expect(createRequest.request.method).toBe('POST');
    expect(createRequest.request.body).toEqual({
      name: graphRecord.name,
      scenarioId: graphRecord.scenarioId,
      graph: graphRecord.graph,
      strategyId: graphRecord.registrationId,
    });
    createRequest.flush({ ok: true, data: transportGraphRecord });
    await expect(createResponse).resolves.toEqual(graphRecord);

    const updateResponse = api.saveGraph({
      graphId: graphRecord.graphId,
      name: graphRecord.name,
      registrationId: graphRecord.registrationId,
      scenarioId: graphRecord.scenarioId,
      graph: graphRecord.graph,
    });
    const updateRequest = http.expectOne(`${API_BASE}/graphs/graph-1`);
    expect(updateRequest.request.method).toBe('PUT');
    expect(updateRequest.request.body).toEqual({
      name: graphRecord.name,
      scenarioId: graphRecord.scenarioId,
      graph: graphRecord.graph,
      strategyId: graphRecord.registrationId,
    });
    updateRequest.flush({ ok: true, data: transportGraphRecord });
    await expect(updateResponse).resolves.toEqual(graphRecord);

    const deleteResponse = api.deleteGraph('graph/1');
    const deleteRequest = http.expectOne(`${API_BASE}/graphs/graph%2F1`);
    expect(deleteRequest.request.method).toBe('DELETE');
    deleteRequest.flush({ ok: true, data: { graphId: 'graph/1', deleted: true } });
    await expect(deleteResponse).resolves.toBeUndefined();
  });

  it('persists profiles through the workspace API while keeping registration routing opaque', async () => {
    const listResponse = api.listProfiles();
    const listRequest = http.expectOne(`${API_BASE}/profiles`);
    expect(listRequest.request.method).toBe('GET');
    listRequest.flush({ ok: true, data: [transportProfileRecord] });
    await expect(listResponse).resolves.toEqual([profileRecord]);

    const saveResponse = api.saveProfile({
      name: profileRecord.name,
      registrationId: profileRecord.registrationId,
      scenarioId: profileRecord.scenarioId,
      input: profileRecord.input,
      replaySequence: profileRecord.replaySequence,
    });
    const saveRequest = http.expectOne(`${API_BASE}/profiles`);
    expect(saveRequest.request.method).toBe('POST');
    expect(saveRequest.request.body).toEqual({
      name: profileRecord.name,
      scenarioId: profileRecord.scenarioId,
      input: profileRecord.input,
      replaySequence: profileRecord.replaySequence,
      strategyId: 'opaque-registration',
    });
    saveRequest.flush({ ok: true, data: transportProfileRecord });
    await expect(saveResponse).resolves.toEqual(profileRecord);

    const deleteResponse = api.deleteProfile('profile/1');
    const deleteRequest = http.expectOne(`${API_BASE}/profiles/profile%2F1`);
    expect(deleteRequest.request.method).toBe('DELETE');
    deleteRequest.flush({ ok: true, data: { profileId: 'profile/1', deleted: true } });
    await expect(deleteResponse).resolves.toBeUndefined();
  });

  it('creates, resumes, steps, refreshes, resets and cancels persistent graph sessions', async () => {
    const listResponse = api.listSessions();
    const listRequest = http.expectOne(`${API_BASE}/sessions`);
    listRequest.flush({ ok: true, data: [transportSessionRecord] });
    await expect(listResponse).resolves.toEqual([sessionRecord]);

    const createResponse = api.createSession({
      registrationId: 'opaque-registration',
      scenarioId: catalogEntry.id,
      input: sessionRecord.input,
    });
    const createRequest = http.expectOne(`${API_BASE}/sessions`);
    expect(createRequest.request.body).toEqual({
      strategyId: 'opaque-registration',
      scenarioId: catalogEntry.id,
      input: sessionRecord.input,
    });
    createRequest.flush({ ok: true, data: transportSessionRecord });
    await expect(createResponse).resolves.toEqual(sessionRecord);

    const fromProfileResponse = api.createSessionFromProfile('profile-1');
    const fromProfileRequest = http.expectOne(`${API_BASE}/sessions/from-profile`);
    expect(fromProfileRequest.request.body).toEqual({ profileId: 'profile-1' });
    fromProfileRequest.flush({ ok: true, data: transportSessionRecord });
    await expect(fromProfileResponse).resolves.toEqual(sessionRecord);

    const getResponse = api.getSession('session/1');
    const getRequest = http.expectOne(`${API_BASE}/sessions/session%2F1`);
    getRequest.flush({ ok: true, data: transportSessionRecord });
    await expect(getResponse).resolves.toEqual(sessionRecord);

    const stepResponse = api.stepSession({
      sessionId: 'session-1',
      transitionId: 'advance',
      event: { type: 'MARKET_TICK', price: '2' },
    });
    const stepRequest = http.expectOne(`${API_BASE}/sessions/session-1/steps`);
    expect(stepRequest.request.body).toEqual({
      transitionId: 'advance',
      event: { type: 'MARKET_TICK', price: '2' },
    });
    stepRequest.flush({ ok: true, data: transportSessionRecord });
    await expect(stepResponse).resolves.toEqual(sessionRecord);

    const deleteResponse = api.deleteSession('session/1');
    const deleteRequest = http.expectOne(`${API_BASE}/sessions/session%2F1`);
    expect(deleteRequest.request.method).toBe('DELETE');
    deleteRequest.flush({ ok: true, data: { sessionId: 'session/1', deleted: true } });
    await expect(deleteResponse).resolves.toBeUndefined();

    for (const action of ['reset', 'cancel']) {
      const actionResponse = action === 'reset'
        ? api.resetSession('session-1')
        : api.cancelSession('session-1');
      const actionRequest = http.expectOne(`${API_BASE}/sessions/session-1/${action}`);
      expect(actionRequest.request.method).toBe('POST');
      actionRequest.flush({ ok: true, data: transportSessionRecord });
      await expect(actionResponse).resolves.toEqual(sessionRecord);
    }
  });

  it('keeps reusable graph identity on saved profiles and created sessions', async () => {
    const profileResponse = api.saveProfile({
      name: profileRecord.name,
      registrationId: profileRecord.registrationId,
      scenarioId: profileRecord.scenarioId,
      graphId: graphRecord.graphId,
      input: profileRecord.input,
      replaySequence: profileRecord.replaySequence,
    });
    const profileRequest = http.expectOne(`${API_BASE}/profiles`);
    expect(profileRequest.request.body).toEqual({
      name: profileRecord.name,
      scenarioId: profileRecord.scenarioId,
      graphId: graphRecord.graphId,
      input: profileRecord.input,
      replaySequence: profileRecord.replaySequence,
      strategyId: 'opaque-registration',
    });
    profileRequest.flush({
      ok: true,
      data: { ...transportProfileRecord, graphId: graphRecord.graphId },
    });
    await expect(profileResponse).resolves.toMatchObject({ graphId: graphRecord.graphId });

    const sessionResponse = api.createSession({
      registrationId: sessionRecord.registrationId,
      scenarioId: sessionRecord.scenarioId,
      graphId: graphRecord.graphId,
      input: sessionRecord.input,
    });
    const sessionRequest = http.expectOne(`${API_BASE}/sessions`);
    expect(sessionRequest.request.body).toEqual({
      scenarioId: sessionRecord.scenarioId,
      graphId: graphRecord.graphId,
      input: sessionRecord.input,
      strategyId: 'opaque-registration',
    });
    sessionRequest.flush({
      ok: true,
      data: { ...transportSessionRecord, graphId: graphRecord.graphId },
    });
    await expect(sessionResponse).resolves.toMatchObject({ graphId: graphRecord.graphId });
  });

  it('requests exact replay through the server-owned replay gate', async () => {
    const response = api.replay('run/1');
    const request = http.expectOne(`${API_BASE}/runs/run%2F1/replay`);

    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual({});
    request.flush({ ok: true, data: transportRunRecord });

    await expect(response).resolves.toEqual(runRecord);
  });
});
