import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createScenarioRunnerApplication, type ScenarioRunnerGateway } from './application';
import type { ScenarioRunRecord } from './core/run-contract';
import type { ScenarioGraphDefinition, ScenarioGraphSession, ScenarioRunProfile } from './core/workspace-contract';

const scenario = {
  catalogKey: 'opaque-registration::example-scenario',
  registrationId: 'opaque-registration',
  strategyKey: 'strategy-alpha',
  strategyName: 'Backend Strategy Alpha',
  id: 'example-scenario',
  name: 'Example scenario',
  layer: 'application',
  status: 'PUBLISHED',
  executionStatus: 'EXECUTABLE' as const,
  executable: true,
  inputSchema: {
    type: 'object' as const,
    required: ['value'],
    additionalProperties: false,
    properties: { value: { type: 'string', pattern: '^[a-z]+$' } },
  },
  defaultInput: { value: 'ready' },
  graph: { startNodeId: 'start', maxTransitions: 1, nodes: [{ id: 'start', kind: 'STATE' }, { id: 'done', kind: 'TERMINAL' }], transitions: [{ id: 'advance', from: 'start', to: 'done', eventType: 'MARKET_TICK' }] },
  metadata: { customBackendField: { nested: true } },
};

const blockedScenario = {
  ...scenario,
  catalogKey: 'another-opaque-registration::blocked-example',
  registrationId: 'another-opaque-registration',
  strategyKey: 'strategy-beta',
  strategyName: 'Backend Strategy Beta',
  id: 'blocked-example',
  executionStatus: 'BLOCKED' as const,
  executable: false,
  defaultInput: {},
};

const run = (overrides: Partial<ScenarioRunRecord> = {}): ScenarioRunRecord => ({
  runId: 'run-1',
  registrationId: 'opaque-registration',
  scenarioId: scenario.id,
  status: 'Completed',
  createdAt: '2026-11-25T00:00:00Z',
  updatedAt: '2026-11-25T00:00:01Z',
  startedAt: '2026-11-25T00:00:00Z',
  completedAt: '2026-11-25T00:00:01Z',
  input: { value: 'ready' },
  output: { trace: [{ id: 'step-1', kind: 'event', label: 'Backend event' }] },
  diagnostics: [],
  transitions: [{ status: 'Completed', at: '2026-11-25T00:00:01Z' }],
  ...overrides,
});

const graphDefinition: ScenarioGraphDefinition = {
  graphId: 'graph-1',
  name: 'Concurrent lifecycle',
  registrationId: 'opaque-registration',
  scenarioId: scenario.id,
  graph: scenario.graph,
  updatedAt: '2026-12-05T12:00:00Z',
};

const profile: ScenarioRunProfile = {
  profileId: 'profile-1',
  name: 'Market tick',
  registrationId: 'opaque-registration',
  scenarioId: scenario.id,
  input: { value: 'ready' },
  replaySequence: [{ transitionId: 'advance', event: { type: 'MARKET_TICK', price: '2' } }],
  currentNodeId: 'done',
  updatedAt: '2026-12-05T12:00:00Z',
};
const graphSession: ScenarioGraphSession = {
  sessionId: 'session-1',
  registrationId: 'opaque-registration',
  scenarioId: scenario.id,
  input: { value: 'ready' },
  graph: scenario.graph,
  replaySequence: [],
  currentNodeId: 'start',
  status: 'READY',
  availableTransitionIds: ['advance'],
  latestRunId: null,
  latestRunStatus: null,
  diagnostics: [],
  createdAt: '2026-12-05T12:00:00Z',
  updatedAt: '2026-12-05T12:00:00Z',
};

function createGateway() {
  const gateway: ScenarioRunnerGateway = {
    loadCatalog: vi.fn().mockResolvedValue([scenario, blockedScenario]),
    loadHistory: vi.fn().mockResolvedValue([run()]),
    submit: vi.fn().mockResolvedValue(run({ status: 'Accepted', output: null })),
    getRun: vi.fn().mockResolvedValue(run()),
    waitForRun: vi.fn().mockResolvedValue(run({ status: 'Completed' })),
    cancel: vi.fn().mockResolvedValue(undefined),
    replay: vi.fn().mockResolvedValue(run({ runId: 'run-2', replayOfRunId: 'run-1' })),
    listGraphs: vi.fn().mockResolvedValue([graphDefinition]),
    getGraph: vi.fn().mockResolvedValue(graphDefinition),
    saveGraph: vi.fn().mockResolvedValue(graphDefinition),
    deleteGraph: vi.fn().mockResolvedValue(undefined),
    listProfiles: vi.fn().mockResolvedValue([profile]),
    saveProfile: vi.fn().mockResolvedValue(profile),
    deleteProfile: vi.fn().mockResolvedValue(undefined),
    listSessions: vi.fn().mockResolvedValue([graphSession]),
    createSession: vi.fn().mockResolvedValue(graphSession),
    createSessionFromProfile: vi.fn().mockResolvedValue(graphSession),
    getSession: vi.fn().mockResolvedValue(graphSession),
    stepSession: vi.fn().mockResolvedValue(graphSession),
    resetSession: vi.fn().mockResolvedValue(graphSession),
    cancelSession: vi.fn().mockResolvedValue(graphSession),
    deleteSession: vi.fn().mockResolvedValue(undefined),
  };
  return gateway;
}

describe('framework-independent Scenario Runner application', () => {
  let gateway: ReturnType<typeof createGateway>;
  let application: ReturnType<typeof createScenarioRunnerApplication>;

  beforeEach(() => {
    gateway = createGateway();
    application = createScenarioRunnerApplication({ gateway });
  });

  it('loads a flat backend-owned scenario catalogue and run history', async () => {
    const workspace = await application.loadWorkspace();

    expect(gateway.loadCatalog).toHaveBeenCalledOnce();
    expect(gateway.loadHistory).toHaveBeenCalledOnce();
    expect(workspace.catalog).toEqual([scenario, blockedScenario]);
    expect(workspace.history[0].runId).toBe('run-1');
    expect(workspace.graphs).toEqual([]);
    expect(workspace.profiles).toEqual([]);
    expect(workspace.sessions).toEqual([]);
    expect(gateway.listGraphs).not.toHaveBeenCalled();
    expect(gateway.listProfiles).not.toHaveBeenCalled();
    expect(gateway.listSessions).not.toHaveBeenCalled();
    expect(workspace.workspaceError).toBeNull();
  });

  it('does not request reusable graphs, profiles or sessions in read-only DSR', async () => {
    const workspace = await application.loadWorkspace();

    expect(workspace.graphs).toEqual([]);
    expect(workspace.profiles).toEqual([]);
    expect(workspace.sessions).toEqual([]);
    expect(gateway.listGraphs).not.toHaveBeenCalled();
    expect(gateway.listProfiles).not.toHaveBeenCalled();
    expect(gateway.listSessions).not.toHaveBeenCalled();
  });

  it('selects only a reusable graph belonging to the current scenario', async () => {
    await application.loadWorkspace();

    expect(application.selectGraph({
      catalogKey: scenario.catalogKey,
      graphId: graphDefinition.graphId,
      graphs: [graphDefinition],
    })).toEqual(graphDefinition);
    expect(() => application.selectGraph({
      catalogKey: blockedScenario.catalogKey,
      graphId: graphDefinition.graphId,
      graphs: [graphDefinition],
    })).toThrow(/does not belong to the current scenario/);
  });

  it('rejects malformed reusable graph JSON before calling the workspace API', async () => {
    await application.loadWorkspace();

    await expect(application.saveGraph({
      catalogKey: scenario.catalogKey,
      name: graphDefinition.name,
      graphJson: '{invalid',
    })).rejects.toThrow(/Graph definition JSON is invalid/);
    expect(gateway.saveGraph).not.toHaveBeenCalled();
  });

  it('saves and deletes a reusable graph through the backend-owned workspace API', async () => {
    await application.loadWorkspace();

    await expect(application.saveGraph({
      catalogKey: scenario.catalogKey,
      name: graphDefinition.name,
      graphJson: JSON.stringify(graphDefinition.graph),
    })).resolves.toEqual(graphDefinition);
    expect(gateway.saveGraph).toHaveBeenCalledWith({
      name: graphDefinition.name,
      registrationId: scenario.registrationId,
      scenarioId: scenario.id,
      graph: graphDefinition.graph,
    });

    await application.deleteGraph({ graphId: graphDefinition.graphId });
    expect(gateway.deleteGraph).toHaveBeenCalledWith(graphDefinition.graphId);
  });

  it('keeps the catalogue available when history is temporarily unavailable', async () => {
    gateway.loadHistory = vi.fn().mockRejectedValue(new Error('History service unavailable'));

    const workspace = await application.loadWorkspace();

    expect(workspace.catalog).toEqual([scenario, blockedScenario]);
    expect(workspace.history).toEqual([]);
    expect(workspace.historyError).toBe('History service unavailable');
  });

  it('selects a scenario by its opaque catalogue key and returns backend defaults', async () => {
    await application.loadWorkspace();

    expect(application.selectScenario({ catalogKey: scenario.catalogKey })).toEqual({
      inputJson: JSON.stringify(scenario.defaultInput, null, 2),
    });
  });

  it('keeps equal scenario IDs distinct across opaque registrations', async () => {
    const secondRegistration = {
      ...scenario,
      catalogKey: '["second-registration","example-scenario"]',
      registrationId: 'second-registration',
      name: 'Same ID from another registration',
      defaultInput: { value: 'other' },
    };
    gateway.loadCatalog = vi.fn().mockResolvedValue([scenario, secondRegistration]);
    await application.loadWorkspace();

    expect(application.selectScenario({ catalogKey: secondRegistration.catalogKey })).toEqual({
      inputJson: JSON.stringify({ value: 'other' }, null, 2),
    });
  });

  it('fails closed for a backend-blocked scenario', async () => {
    await expect(application.submitRun({
      catalogKey: blockedScenario.catalogKey,
      inputJson: '{}',
    })).rejects.toThrow(/not executable/i);

    expect(gateway.submit).not.toHaveBeenCalled();
  });

  it('validates schema input before submitting and reports generic schema violations', async () => {
    await expect(application.submitRun({
      catalogKey: scenario.catalogKey,
      inputJson: JSON.stringify({ value: 'INVALID', extra: true }),
    })).rejects.toThrow(/Unknown input field: extra/);

    expect(gateway.submit).not.toHaveBeenCalled();
  });

  it('submits using the opaque backend routing token without interpreting it', async () => {
    const snapshot = await application.submitRun({
      catalogKey: scenario.catalogKey,
      inputJson: JSON.stringify({ value: 'updated' }),
    });

    expect(gateway.submit).toHaveBeenCalledWith({
      registrationId: 'opaque-registration',
      scenarioId: scenario.id,
      input: { value: 'updated' },
    });
    expect(gateway.getRun).toHaveBeenCalledWith('run-1');
    expect(snapshot.run.status).toBe('Completed');
    expect(snapshot.trace).toEqual([{ id: 'step-1', kind: 'event', label: 'Backend event' }]);
  });

  it('passes graph execution separately from validated scenario input', async () => {
    const execution = {
      mode: 'graph' as const,
      replaySequence: [],
      nextStep: { transitionId: 'advance', event: { type: 'MARKET_TICK', price: '2' } },
    };
    await application.submitRun({
      catalogKey: scenario.catalogKey,
      inputJson: JSON.stringify({ value: 'updated' }),
      execution,
    });
    expect(gateway.submit).toHaveBeenCalledWith({
      registrationId: 'opaque-registration',
      scenarioId: scenario.id,
      input: { value: 'updated' },
      execution,
    });
  });

  it('saves validated profiles through the backend workspace port', async () => {
    await application.loadWorkspace();
    const saved = await application.saveProfile({
      catalogKey: scenario.catalogKey,
      name: 'Market tick',
      inputJson: JSON.stringify({ value: 'ready' }),
      replaySequence: profile.replaySequence,
    });
    expect(gateway.saveProfile).toHaveBeenCalledWith({
      name: 'Market tick',
      registrationId: scenario.registrationId,
      scenarioId: scenario.id,
      input: { value: 'ready' },
      replaySequence: profile.replaySequence,
    });
    expect(saved).toEqual(profile);
  });

  it('creates and advances canonical graph sessions through backend operations', async () => {
    await application.loadWorkspace();
    await expect(application.createGraphSession({
      catalogKey: scenario.catalogKey,
      inputJson: JSON.stringify({ value: 'ready' }),
    })).resolves.toEqual(graphSession);
    expect(gateway.createSession).toHaveBeenCalledWith({
      registrationId: scenario.registrationId,
      scenarioId: scenario.id,
      input: { value: 'ready' },
    });
    await application.stepGraphSession({
      sessionId: graphSession.sessionId,
      transitionId: 'advance',
      event: { type: 'MARKET_TICK', price: '2' },
    });
    expect(gateway.stepSession).toHaveBeenCalledWith({
      sessionId: graphSession.sessionId,
      transitionId: 'advance',
      event: { type: 'MARKET_TICK', price: '2' },
    });
  });

  it('restores graph sessions from saved profiles and delegates lifecycle controls', async () => {
    await application.createGraphSessionFromProfile({ profileId: profile.profileId });
    await application.refreshGraphSession({ sessionId: graphSession.sessionId });
    await application.resetGraphSession({ sessionId: graphSession.sessionId });
    await application.cancelGraphSession({ sessionId: graphSession.sessionId });
    expect(gateway.createSessionFromProfile).toHaveBeenCalledWith(profile.profileId);
    expect(gateway.getSession).toHaveBeenCalledWith(graphSession.sessionId);
    expect(gateway.resetSession).toHaveBeenCalledWith(graphSession.sessionId);
    expect(gateway.cancelSession).toHaveBeenCalledWith(graphSession.sessionId);
  });

  it('executes a selected graph transition through a durable backend session', async () => {
    gateway.stepSession = vi.fn().mockResolvedValue({
      ...graphSession,
      latestRunId: 'run-1',
      latestRunStatus: 'Completed',
      status: 'PAUSED',
      currentNodeId: 'done',
      availableTransitionIds: [],
    });
    const result = await application.executeGraphStep({
      catalogKey: scenario.catalogKey,
      inputJson: JSON.stringify({ value: 'ready' }),
      session: null,
      transitionId: 'advance',
      eventJson: '{"price":"2"}',
    });
    expect(gateway.createSession).toHaveBeenCalledWith({
      registrationId: scenario.registrationId,
      scenarioId: scenario.id,
      input: { value: 'ready' },
    });
    expect(gateway.stepSession).toHaveBeenCalledWith({
      sessionId: graphSession.sessionId,
      transitionId: 'advance',
      event: { price: '2', type: 'MARKET_TICK' },
    });
    expect(result.session.currentNodeId).toBe('done');
    expect(result.runSnapshot?.run.runId).toBe('run-1');
  });

  it('compares saved profiles sequentially using backend run completion and assertions', async () => {
    gateway.listProfiles = vi.fn().mockResolvedValue([
      profile,
      { ...profile, profileId: 'profile-2', name: 'Second market path' },
    ]);
    const results = await application.compareSavedProfiles({ catalogKey: scenario.catalogKey });
    expect(gateway.submit).toHaveBeenCalledTimes(2);
    expect(gateway.waitForRun).toHaveBeenCalledTimes(2);
    expect(results.map((item) => item.profileName)).toEqual(['Market tick', 'Second market path']);
    expect(results.every((item) => item.run?.status === 'Completed')).toBe(true);
  });

  it('compares only profiles bound to the selected reusable graph', async () => {
    const firstGraphProfile = {
      ...profile,
      profileId: 'graph-profile-1',
      graphId: graphDefinition.graphId,
    };
    const secondGraphProfile = {
      ...profile,
      profileId: 'graph-profile-2',
      name: 'Second graph path',
      graphId: graphDefinition.graphId,
    };
    gateway.listProfiles = vi.fn().mockResolvedValue([profile, firstGraphProfile, secondGraphProfile]);

    const results = await application.compareSavedProfiles({
      catalogKey: scenario.catalogKey,
      graphId: graphDefinition.graphId,
    });

    expect(gateway.getGraph).toHaveBeenCalledWith(graphDefinition.graphId);
    expect(results.map((item) => item.profileId)).toEqual(['graph-profile-1', 'graph-profile-2']);
    expect(gateway.submit).toHaveBeenCalledTimes(2);
  });

  it('compares only selected profiles in the requested order', async () => {
    const secondProfile = { ...profile, profileId: 'profile-2', name: 'Second market path' };
    const thirdProfile = { ...profile, profileId: 'profile-3', name: 'Third market path' };
    gateway.listProfiles = vi.fn().mockResolvedValue([profile, secondProfile, thirdProfile]);

    const results = await application.compareSavedProfiles({
      catalogKey: scenario.catalogKey,
      profileIds: ['profile-3', 'profile-2'],
    });

    expect(results.map((item) => item.profileId), 'Batch results must follow the selected profile order.').toEqual(['profile-3', 'profile-2']);
    expect(gateway.submit, 'Unselected saved profiles must not be submitted for execution.').toHaveBeenCalledTimes(2);
  });

  it('reports progress as selected batch profiles execute sequentially', async () => {
    const secondProfile = { ...profile, profileId: 'profile-2', name: 'Second market path' };
    gateway.listProfiles = vi.fn().mockResolvedValue([profile, secondProfile]);
    const progress: Array<{
      completed: number;
      total: number;
      currentProfileId: string;
      currentProfileName: string;
      phase: string;
    }> = [];

    await application.compareSavedProfiles({
      catalogKey: scenario.catalogKey,
      profileIds: ['profile-1', 'profile-2'],
      onProgress: (item) => progress.push(item),
    });

    expect(progress.map((item) => [item.completed, item.total, item.currentProfileId, item.phase])).toEqual([
      [0, 2, 'profile-1', 'RUNNING'],
      [1, 2, 'profile-1', 'COMPLETED'],
      [1, 2, 'profile-2', 'RUNNING'],
      [2, 2, 'profile-2', 'COMPLETED'],
    ]);
  });

  it('rejects selected batch profile IDs that do not belong to the current scenario', async () => {
    await expect(application.compareSavedProfiles({
      catalogKey: scenario.catalogKey,
      profileIds: ['profile-1', 'missing-profile'],
    }), 'A batch must fail closed when any selected profile is missing.').rejects.toThrow(/selected profile/i);

    expect(gateway.submit, 'Invalid profile selections must not start any runs.').not.toHaveBeenCalled();
  });

  it('delegates terminal run polling to the HTTP gateway', async () => {
    const snapshot = await application.waitForRun({
      runId: 'run-1',
      timeoutMs: 100,
      pollIntervalMs: 0,
    });
    expect(gateway.waitForRun).toHaveBeenCalledWith({
      runId: 'run-1',
      timeoutMs: 100,
      pollIntervalMs: 0,
    });
    expect(snapshot.run.status).toBe('Completed');
  });

  it('returns authoritative run details and cached history when history refresh fails', async () => {
    await application.loadWorkspace();
    gateway.loadHistory = vi.fn().mockRejectedValue(new Error('History service unavailable'));

    const snapshot = await application.refreshRun({ runId: 'run-1' });

    expect(snapshot.run.runId).toBe('run-1');
    expect(snapshot.history).toEqual([run()]);
    expect(snapshot.historyError).toBe('History service unavailable');
  });

  it('refreshes the selected run for a matching event and history for a background event', async () => {
    const selected = await application.refreshAfterEvent({ runId: 'run-1', activeRunId: 'run-1' });
    const background = await application.refreshAfterEvent({ runId: 'run-background', activeRunId: 'run-1' });

    expect(selected.kind).toBe('run');
    expect(background.kind).toBe('history');
    expect(gateway.getRun).toHaveBeenCalledWith('run-1');
  });

  it('cancels through the gateway and reads authoritative run state afterwards', async () => {
    const snapshot = await application.cancelRun({ runId: 'run-1' });

    expect(gateway.cancel).toHaveBeenCalledWith('run-1');
    expect(gateway.getRun).toHaveBeenCalledWith('run-1');
    expect(snapshot.run.status).toBe('Completed');
  });

  it('loads historical inputs and replays a run through the gateway', async () => {
    const historical = await application.loadHistoryRun({ runId: 'run-1' });
    gateway.getRun = vi.fn().mockImplementation((runId: string) => Promise.resolve(run({ runId })));
    const replay = await application.replayRun({ runId: 'run-1' });

    expect(historical.inputJson).toBe(JSON.stringify({ value: 'ready' }, null, 2));
    expect(replay.run.runId).toBe('run-2');
    expect(gateway.replay).toHaveBeenCalledWith('run-1');
  });

  it('rejects malformed JSON before making an API request', async () => {
    await expect(application.submitRun({
      catalogKey: scenario.catalogKey,
      inputJson: '{invalid',
    })).rejects.toThrow();

    expect(gateway.submit).not.toHaveBeenCalled();
  });
});
