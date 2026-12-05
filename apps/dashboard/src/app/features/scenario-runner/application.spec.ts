import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createScenarioRunnerApplication, type ScenarioRunnerGateway } from './application';
import type { ScenarioRunRecord } from './core/run-contract';

const scenario = {
  catalogKey: 'opaque-registration::example-scenario',
  registrationId: 'opaque-registration',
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

function createGateway() {
  const gateway: ScenarioRunnerGateway = {
    loadCatalog: vi.fn().mockResolvedValue([scenario, blockedScenario]),
    loadHistory: vi.fn().mockResolvedValue([run()]),
    submit: vi.fn().mockResolvedValue(run({ status: 'Accepted', output: null })),
    getRun: vi.fn().mockResolvedValue(run()),
    cancel: vi.fn().mockResolvedValue(undefined),
    replay: vi.fn().mockResolvedValue(run({ runId: 'run-2', replayOfRunId: 'run-1' })),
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

  it('waits for terminal backend status before reporting a completed batch result', async () => {
    gateway.getRun = vi.fn()
      .mockResolvedValueOnce(run({ status: 'Running' }))
      .mockResolvedValueOnce(run({ status: 'Completed' }));
    const snapshot = await application.waitForRun({
      runId: 'run-1',
      timeoutMs: 100,
      pollIntervalMs: 0,
    });
    expect(gateway.getRun).toHaveBeenCalledTimes(2);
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
