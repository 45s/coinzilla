import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ScenarioRunnerApi } from './api';
import type { ScenarioCatalogEntry } from './application';
import type { ScenarioRunRecord } from './core/run-contract';
import type { ScenarioGraphDefinition, ScenarioGraphSession, ScenarioRunProfile } from './core/workspace-contract';
import { ScenarioRunnerComponent } from './page';

const executable: ScenarioCatalogEntry = {
  catalogKey: 'opaque-one::scenario-one',
  registrationId: 'opaque-one',
  id: 'scenario-one',
  name: 'Backend scenario one',
  layer: 'application',
  status: 'PUBLISHED',
  executionStatus: 'EXECUTABLE',
  executable: true,
  inputSchema: { type: 'object', required: ['input'], additionalProperties: false, properties: { input: { type: 'string' } } },
  defaultInput: { input: 'default' },
  description: 'Description supplied by the backend.',
  metadata: { unknownField: { retained: true } },
  graph: { startNodeId: 'start', maxTransitions: 1, nodes: [{ id: 'start', kind: 'STATE' }, { id: 'done', kind: 'TERMINAL' }], transitions: [{ id: 'advance', from: 'start', to: 'done', eventType: 'MARKET_TICK' }] },
};
const blocked: ScenarioCatalogEntry = {
  ...executable,
  catalogKey: 'opaque-two::scenario-two',
  registrationId: 'opaque-two',
  id: 'scenario-two',
  name: 'Backend scenario two',
  executionStatus: 'BLOCKED',
  executable: false,
  defaultInput: {},
  readinessReasons: ['Backend has not registered an execution adapter.'],
};
const runRecord: ScenarioRunRecord = {
  runId: 'run-1',
  registrationId: executable.registrationId,
  scenarioId: executable.id,
  status: 'Completed',
  executionMode: 'simulation-only',
  createdAt: '2026-11-29T00:00:00Z',
  updatedAt: '2026-11-29T00:00:01Z',
  startedAt: '2026-11-29T00:00:00Z',
  completedAt: '2026-11-29T00:00:01Z',
  input: { input: 'default' },
  output: {
    trace: [{ id: 'event-1', kind: 'backend-event', label: 'A backend event', custom: true }],
    assertions: [{ id: 'assertion-1', label: 'A backend assertion', passed: true }],
  },
  diagnostics: [],
  transitions: [{ status: 'Completed', at: '2026-11-29T00:00:01Z' }],
};

const graphRecord: ScenarioGraphDefinition = {
  graphId: 'graph-1',
  name: 'Concurrent order lifecycle',
  registrationId: executable.registrationId,
  scenarioId: executable.id,
  graph: executable.graph!,
  updatedAt: '2026-12-05T12:00:00Z',
};

const profileRecord: ScenarioRunProfile = {
  profileId: 'profile-1',
  name: 'Default market tick',
  registrationId: executable.registrationId,
  scenarioId: executable.id,
  input: { input: 'default' },
  replaySequence: [],
  currentNodeId: 'start',
  updatedAt: '2026-12-05T12:00:00Z',
};
const sessionRecord: ScenarioGraphSession = {
  sessionId: 'session-1',
  registrationId: executable.registrationId,
  scenarioId: executable.id,
  input: { input: 'default' },
  graph: executable.graph!,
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

describe('ScenarioRunnerComponent generic DTO client', () => {
  let component: ScenarioRunnerComponent;
  let nativeElement: HTMLElement;
  let fixture: ComponentFixture<ScenarioRunnerComponent>;
  let apiGateway: {
    submit: ReturnType<typeof vi.fn>;
    getGraph: ReturnType<typeof vi.fn>;
    saveGraph: ReturnType<typeof vi.fn>;
    deleteGraph: ReturnType<typeof vi.fn>;
    createSession: ReturnType<typeof vi.fn>;
    createSessionFromProfile: ReturnType<typeof vi.fn>;
    saveProfile: ReturnType<typeof vi.fn>;
    stepSession: ReturnType<typeof vi.fn>;
    cancelSession: ReturnType<typeof vi.fn>;
    deleteProfile: ReturnType<typeof vi.fn>;
    deleteSession: ReturnType<typeof vi.fn>;
    resetSession: ReturnType<typeof vi.fn>;
    getSession: ReturnType<typeof vi.fn>;
    getRun: ReturnType<typeof vi.fn>;
  };

  afterEach(() => {
    vi.restoreAllMocks();
  });

  beforeEach(async () => {
    class MockEventSocket extends EventTarget {
      readyState = 0;
      close = vi.fn(() => {
        this.readyState = 3;
      });
    }
    const socket = new MockEventSocket() as unknown as WebSocket;
    const api = {
      loadCatalog: vi.fn().mockResolvedValue([executable, blocked]),
      loadHistory: vi.fn().mockResolvedValue([runRecord]),
      submit: vi.fn().mockResolvedValue(runRecord),
      getRun: vi.fn().mockResolvedValue(runRecord),
      cancel: vi.fn().mockResolvedValue(undefined),
      replay: vi.fn().mockResolvedValue(runRecord),
      listGraphs: vi.fn().mockResolvedValue([]),
      getGraph: vi.fn().mockResolvedValue(graphRecord),
      saveGraph: vi.fn().mockImplementation((input: {
        readonly graphId?: string;
        readonly name: string;
        readonly registrationId: string;
        readonly scenarioId: string;
        readonly graph: ScenarioGraphDefinition['graph'];
      }) => Promise.resolve({
        ...graphRecord,
        graphId: input.graphId ?? graphRecord.graphId,
        name: input.name,
        registrationId: input.registrationId,
        scenarioId: input.scenarioId,
        graph: input.graph,
      })),
      deleteGraph: vi.fn().mockResolvedValue(undefined),
      listProfiles: vi.fn().mockResolvedValue([profileRecord]),
      saveProfile: vi.fn().mockImplementation((input: {
      readonly name: string;
      readonly registrationId: string;
      readonly scenarioId: string;
      readonly graphId?: string | null;
      readonly input: unknown;
      readonly replaySequence: ScenarioRunProfile['replaySequence'];
    }) => Promise.resolve({
      ...profileRecord,
      profileId: 'profile-2',
      name: input.name,
      registrationId: input.registrationId,
      scenarioId: input.scenarioId,
      graphId: input.graphId,
      input: input.input,
      replaySequence: input.replaySequence,
    })),
      deleteProfile: vi.fn().mockResolvedValue(undefined),
      listSessions: vi.fn().mockResolvedValue([]),
      createSession: vi.fn().mockImplementation((input: { readonly graphId?: string | null }) =>
        Promise.resolve({
          ...sessionRecord,
          ...(input.graphId ? { graphId: input.graphId } : {}),
        })),
      createSessionFromProfile: vi.fn().mockResolvedValue(sessionRecord),
      getSession: vi.fn().mockResolvedValue(sessionRecord),
      stepSession: vi.fn().mockResolvedValue({
        ...sessionRecord,
        status: 'PAUSED',
        currentNodeId: 'done',
        replaySequence: [{ transitionId: 'advance', event: { type: 'MARKET_TICK' } }],
        latestRunId: runRecord.runId,
        latestRunStatus: 'Completed',
        availableTransitionIds: [],
      }),
      resetSession: vi.fn().mockResolvedValue(sessionRecord),
      cancelSession: vi.fn().mockResolvedValue(sessionRecord),
      deleteSession: vi.fn().mockResolvedValue(undefined),
      createEventSocket: vi.fn().mockReturnValue(socket),
    };
    apiGateway = api;
    TestBed.configureTestingModule({
      imports: [ScenarioRunnerComponent],
      providers: [{ provide: ScenarioRunnerApi, useValue: api }],
    });
    fixture = TestBed.createComponent(ScenarioRunnerComponent);
    component = fixture.componentInstance;
    nativeElement = fixture.nativeElement as HTMLElement;
    await fixture.whenStable();
    fixture.detectChanges();
  });

  it('renders one flat scenario selector and never exposes a strategy selector', () => {
    expect(nativeElement.querySelector('.strategy-control')).toBeNull();
    expect(nativeElement.querySelectorAll('.scenario-control option')).toHaveLength(2);
    expect(nativeElement.textContent).not.toContain('Recovery Seller');
    expect(nativeElement.textContent).not.toContain('Conservative');
    expect(nativeElement.textContent).not.toContain('Strategy');
  });

  it('renders backend metadata as supplied and gates execution on backend readiness', () => {
    component.selectScenario(blocked.catalogKey);
    fixture.detectChanges();

    const runButton = Array.from(nativeElement.querySelectorAll<HTMLButtonElement>('.actions button'))
      .find((button) => button.textContent?.trim() === 'Run scenario');
    const inputEditor = nativeElement.querySelector<HTMLTextAreaElement>('.input-label textarea');
    expect(runButton?.disabled, 'A backend-blocked scenario must not allow ordinary execution.').toBe(true);
    expect(inputEditor?.disabled, 'A backend-blocked scenario must not allow editing an executable input.').toBe(true);
    expect(nativeElement.textContent, 'The UI must explain the backend readiness blocker.').toContain('Backend has not registered an execution adapter.');

    component.selectScenario(executable.catalogKey);
    fixture.detectChanges();
    const readyRunButton = Array.from(nativeElement.querySelectorAll<HTMLButtonElement>('.actions button'))
      .find((button) => button.textContent?.trim() === 'Run scenario');
    const readyInputEditor = nativeElement.querySelector<HTMLTextAreaElement>('.input-label textarea');
    expect(readyRunButton?.disabled, 'A backend-executable scenario must enable ordinary execution.').toBe(false);
    expect(readyInputEditor?.disabled, 'A backend-executable scenario must enable its input editor.').toBe(false);
    expect(nativeElement.textContent, 'Backend-provided scenario descriptions must be visible.').toContain('Description supplied by the backend.');
    expect(nativeElement.textContent, 'Unknown backend metadata must remain inspectable.').toContain('unknownField');
  });

  it('shows generic execution, trace and assertion evidence without trading-specific projections', async () => {
    await component.selectHistory(runRecord.runId);
    fixture.detectChanges();

    const text = nativeElement.textContent ?? '';
    expect(text).toContain('A backend event');
    expect(text).toContain('A backend assertion');
    expect(text).toContain('1 / 1 passed');
    expect(text).toContain('Execution mode: simulation-only');
    expect(text).not.toContain('BUY');
    expect(text).not.toContain('SELL');
    expect(text).not.toContain('STOP');
    expect(text).not.toContain('Trading lifecycle');
    expect(text).not.toContain('Accounting / cycle');
  });

  it('submits the selected DTO and uses its defaults', async () => {
    component.updateInput('{"input":"changed"}');
    await component.execute();
    expect(component.run()?.runId).toBe('run-1');
  });

  it('clears the selected session and shows saved profile metadata', async () => {
    component.profiles.set([profileRecord]);
    component.selectedProfileId.set(profileRecord.profileId);
    component.graphSession.set(sessionRecord);
    await component.selectGraphSession('');
    fixture.detectChanges();

    expect(component.graphSession()).toBeNull();
    expect(component.profileReplaySequence()).toEqual(profileRecord.replaySequence);
    expect(JSON.parse(component.inputJson())).toEqual(profileRecord.input);
    expect(nativeElement.textContent).toContain(profileRecord.scenarioId);
    expect(nativeElement.textContent).toContain(profileRecord.updatedAt);
  });

  it('renders batch progress and keeps batch results available while inspecting a run', async () => {
    component.batchProgress.set({
      completed: 1,
      total: 2,
      currentProfileId: 'profile-2',
      currentProfileName: 'Second market path',
      phase: 'RUNNING',
    });
    component.batchResults.set([{
      profileId: profileRecord.profileId,
      profileName: profileRecord.name,
      run: runRecord,
      error: null,
    }]);
    fixture.detectChanges();

    expect(nativeElement.querySelector('[data-batch-progress]')?.textContent).toContain('1 / 2');
    const inspectButton = Array.from(nativeElement.querySelectorAll('button'))
      .find((button) => button.textContent?.trim() === 'Inspect run');
    expect(inspectButton, 'A batch result must link to its individual run evidence.').toBeTruthy();
    inspectButton?.click();
    await fixture.whenStable();

    expect(apiGateway.getRun).toHaveBeenCalledWith(runRecord.runId);
    expect(component.run()?.runId).toBe(runRecord.runId);
    expect(component.batchResults(), 'Inspecting a run must preserve the batch comparison context.').toHaveLength(1);
  });

  it('renders backend graph nodes and directed transitions in a scrollable diagram', () => {
    component.selectScenario(executable.catalogKey);
    fixture.detectChanges();

    const viewport = nativeElement.querySelector('[aria-label="Scrollable scenario graph diagram"]');
    const canvas = nativeElement.querySelector<SVGSVGElement>('.graph-canvas');
    expect(viewport, 'The graph diagram must be keyboard-focusable and scrollable.').toBeTruthy();
    expect(canvas, 'The canonical graph must be rendered as an SVG diagram.').toBeTruthy();
    expect(canvas?.querySelectorAll('.graph-node-visual'), 'Every backend-published graph node must appear in the diagram.').toHaveLength(executable.graph?.nodes.length ?? 0);
    expect(canvas?.querySelectorAll('.graph-edge'), 'Every backend-published graph transition must appear as a directed edge.').toHaveLength(executable.graph?.transitions.length ?? 0);
  });

  it('renders selectable saved profiles for a batch comparison', () => {
    component.profiles.set([
      profileRecord,
      { ...profileRecord, profileId: 'profile-2', name: 'Second profile' },
    ]);
    fixture.detectChanges();

    const checkboxes = nativeElement.querySelectorAll<HTMLInputElement>('.batch-profile-option input[type="checkbox"]');
    expect(checkboxes, 'Every comparable saved profile must have an explicit batch-selection control.').toHaveLength(2);
    expect(nativeElement.querySelector<HTMLButtonElement>('.batch-compare-button')?.disabled, 'A batch with fewer than two selected profiles must be disabled.').toBe(true);

    checkboxes[1].checked = true;
    checkboxes[1].dispatchEvent(new Event('change'));
    fixture.detectChanges();
    expect(component.selectedBatchProfileIds(), 'Selecting a profile must update the batch selection state.').toContain('profile-2');
    expect(nativeElement.querySelector<HTMLButtonElement>('.batch-compare-button')?.disabled, 'Two selected profiles must enable batch comparison.').toBe(false);

    checkboxes[0].checked = false;
    checkboxes[0].dispatchEvent(new Event('change'));
    fixture.detectChanges();
    expect(nativeElement.querySelector<HTMLButtonElement>('.batch-compare-button')?.disabled, 'Removing a selection must disable a batch with fewer than two profiles.').toBe(true);
  });

  it('edits and persists a reusable graph without mutating the canonical scenario graph', async () => {
    component.graphs.set([graphRecord]);
    component.selectGraph(graphRecord.graphId);
    const editedGraph = {
      ...executable.graph!,
      maxTransitions: 2,
    };
    component.updateGraphName('Edited concurrent lifecycle');
    component.updateGraphDefinition(JSON.stringify(editedGraph));

    await component.saveGraph();

    expect(apiGateway.saveGraph).toHaveBeenCalledWith({
      name: 'Edited concurrent lifecycle',
      registrationId: executable.registrationId,
      scenarioId: executable.id,
      graphId: graphRecord.graphId,
      graph: editedGraph,
    });
    expect(component.selectedGraph?.name).toBe('Edited concurrent lifecycle');
    expect(component.activeGraph).toEqual(editedGraph);
    expect(component.selectedScenario?.graph).toEqual(executable.graph);
    expect(nativeElement.querySelector('.graph-definition-editor')).not.toBeNull();
  });

  it('associates saved input profiles with the selected reusable graph', async () => {
    component.graphs.set([graphRecord]);
    component.selectGraph(graphRecord.graphId);
    component.updateProfileName('Concurrent lifecycle inputs');

    await component.saveProfile();

    expect(apiGateway.saveProfile).toHaveBeenCalledWith(expect.objectContaining({
      registrationId: executable.registrationId,
      scenarioId: executable.id,
      graphId: graphRecord.graphId,
      name: 'Concurrent lifecycle inputs',
    }));
  });

  it('creates a persistent session against the selected reusable graph', async () => {
    component.graphs.set([graphRecord]);
    component.selectGraph(graphRecord.graphId);

    await component.createGraphSession();

    expect(apiGateway.createSession).toHaveBeenCalledWith({
      registrationId: executable.registrationId,
      scenarioId: executable.id,
      graphId: graphRecord.graphId,
      input: { input: 'default' },
    });
  });

  it('creates a persistent graph session before executing a transition', async () => {
    const createSessionButton = Array.from(nativeElement.querySelectorAll('button'))
      .find((button) => button.textContent?.trim() === 'Create session');

    expect(createSessionButton, 'The graph workspace must offer explicit session creation before stepping.').toBeTruthy();
    createSessionButton?.click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(apiGateway.createSession, 'Creating a graph session must call the Harvester workspace API.').toHaveBeenCalledWith({
      registrationId: executable.registrationId,
      scenarioId: executable.id,
      input: { input: 'default' },
    });
    expect(apiGateway.stepSession, 'Creating a session must not execute a graph transition.').not.toHaveBeenCalled();
    expect(component.graphSession()?.sessionId, 'The newly created backend session must become the active workspace session.').toBe('session-1');
  });

  it('creates a graph session from a selected saved profile without stepping', async () => {
    component.selectProfile(profileRecord.profileId);
    fixture.detectChanges();
    const createFromProfileButton = Array.from(nativeElement.querySelectorAll('button'))
      .find((button) => button.textContent?.trim() === 'Create session from profile');

    expect(createFromProfileButton, 'A selected profile must be usable to create a persistent graph session.').toBeTruthy();
    createFromProfileButton?.click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(apiGateway.createSessionFromProfile, 'Profile-based session creation must call the Harvester workspace API.').toHaveBeenCalledWith(profileRecord.profileId);
    expect(apiGateway.stepSession, 'Creating a session from a profile must not execute a graph transition.').not.toHaveBeenCalled();
    expect(component.graphSession()?.sessionId, 'The created profile session must become the active graph session.').toBe('session-1');
  });

  it('duplicates a saved profile without overwriting its source', async () => {
    component.selectProfile(profileRecord.profileId);
    fixture.detectChanges();
    const duplicateButton = Array.from(nativeElement.querySelectorAll('button'))
      .find((button) => button.textContent?.trim() === 'Duplicate profile');

    expect(duplicateButton, 'A selected saved profile must expose a duplicate action.').toBeTruthy();
    duplicateButton?.click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(apiGateway.saveProfile, 'Duplicating a profile must create a new backend profile without a profileId update target.').toHaveBeenCalledWith(expect.objectContaining({
      name: 'Default market tick copy',
      registrationId: profileRecord.registrationId,
      scenarioId: profileRecord.scenarioId,
      input: profileRecord.input,
      replaySequence: profileRecord.replaySequence,
    }));
    expect(component.selectedProfileId(), 'The duplicate must become the selected profile.').toBe('profile-2');
    expect(component.profiles().some((item) => item.profileId === profileRecord.profileId), 'Duplicating must preserve the original profile.').toBe(true);
  });

  it('renders the backend graph and executes one transition through a persistent session', async () => {
    fixture.detectChanges();
    expect(nativeElement.querySelector('.graph-workspace')).not.toBeNull();
    expect(nativeElement.textContent).toContain('Scenario graph');
    expect(nativeElement.textContent).toContain('MARKET_TICK');
    await component.createGraphSession();
    await component.executeGraphStep();
    expect(apiGateway.createSession).toHaveBeenCalledWith({
      registrationId: executable.registrationId,
      scenarioId: executable.id,
      input: { input: 'default' },
    });
    expect(apiGateway.stepSession).toHaveBeenCalledWith({
      sessionId: 'session-1',
      transitionId: 'advance',
      event: { type: 'MARKET_TICK' },
    });
    expect(component.graphSession()?.status).toBe('PAUSED');
    expect(component.graphSession()?.currentNodeId).toBe('done');
  });

  it('cancels a pending graph step and never lets its late response overwrite the cancellation state', async () => {
    await component.createGraphSession();
    const cancelledSession: ScenarioGraphSession = {
      ...sessionRecord,
      status: 'CANCELLED',
      latestRunId: runRecord.runId,
      latestRunStatus: 'Cancelled',
      availableTransitionIds: [],
    };
    let resolveStep: ((session: ScenarioGraphSession) => void) | undefined;
    apiGateway.stepSession.mockImplementationOnce(() => new Promise((resolve) => {
      resolveStep = resolve;
    }));
    apiGateway.cancelSession.mockResolvedValue(cancelledSession);
    apiGateway.getSession.mockResolvedValue(cancelledSession);

    const pendingStep = component.executeGraphStep();
    expect(component.graphStepRunning(), 'The UI must expose the in-flight graph step state.').toBe(true);
    fixture.detectChanges();
    expect(nativeElement.querySelector<HTMLTextAreaElement>('.input-label textarea')?.disabled, 'Scenario input must be locked while a graph transition is running.').toBe(true);
    expect(Array.from(nativeElement.querySelectorAll('button')).find((button) => button.textContent?.trim() === 'Run scenario')?.disabled, 'Ordinary run submission must be locked while a graph transition is running.').toBe(true);
    const cancelButton = Array.from(nativeElement.querySelectorAll('button'))
      .find((button) => button.textContent?.trim() === 'Cancel active step');
    expect(cancelButton?.disabled, 'Cancellation must be available while the HTTP step request is pending.').toBe(false);

    await component.cancelGraphSession();
    expect(apiGateway.cancelSession, 'Cancellation must target the active persistent session.').toHaveBeenCalledWith(sessionRecord.sessionId);
    resolveStep?.({
      ...sessionRecord,
      status: 'PAUSED',
      currentNodeId: 'done',
      latestRunId: runRecord.runId,
      latestRunStatus: 'Completed',
      availableTransitionIds: [],
      replaySequence: [{ transitionId: 'advance', event: { type: 'MARKET_TICK' } }],
    });
    await pendingStep;

    expect(component.graphSession()?.status, 'The cancellation response must remain authoritative after the step promise settles.').toBe('CANCELLED');
    expect(component.graphSession()?.currentNodeId, 'A cancelled transition must not advance the displayed session node.').toBe('start');
    expect(component.graphStepRunning(), 'The active-step state must clear after cancellation settles.').toBe(false);
  });

  it('refreshes a persisted graph session before resuming it', async () => {
    const refreshedSession = {
      ...sessionRecord,
      status: 'PAUSED',
      currentNodeId: 'done',
      latestRunId: runRecord.runId,
      latestRunStatus: 'Completed',
    };
    component.sessions.set([sessionRecord]);
    apiGateway.getSession.mockResolvedValue(refreshedSession);

    await component.selectGraphSession(sessionRecord.sessionId);

    expect(apiGateway.getSession, 'Resuming a saved session must reload its authoritative backend state.').toHaveBeenCalledWith(sessionRecord.sessionId);
    expect(apiGateway.getRun, 'Resuming a session with a latest run must reload its execution evidence.').toHaveBeenCalledWith(runRecord.runId);
    expect(component.graphSession()?.currentNodeId, 'The resumed workspace must display the refreshed backend node.').toBe('done');
    expect(component.run()?.runId, 'The associated run must be available for inspection after resume.').toBe(runRecord.runId);
  });

  it('does not delete a profile when the user declines confirmation', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    component.selectProfile(profileRecord.profileId);

    await component.deleteProfile();

    expect(confirm, 'Profile deletion must ask for explicit confirmation.').toHaveBeenCalled();
    expect(apiGateway.deleteProfile, 'Declining profile deletion must not call the backend.').not.toHaveBeenCalled();
  });

  it('does not reset or delete a graph session when the user declines confirmation', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    component.graphSession.set(sessionRecord);

    await component.resetGraphSession();
    await component.deleteGraphSession();

    expect(confirm, 'Reset and delete must each require explicit confirmation.').toHaveBeenCalledTimes(2);
    expect(apiGateway.resetSession, 'Declining session reset must not call the backend.').not.toHaveBeenCalled();
    expect(apiGateway.deleteSession, 'Declining session deletion must not call the backend.').not.toHaveBeenCalled();
  });

  it('preserves complete unknown source fields in the technical inspector', async () => {
    await component.selectHistory(runRecord.runId);
    fixture.detectChanges();

    expect(nativeElement.querySelector('app-json-tree')).not.toBeNull();
    expect(JSON.parse(component.rawJson)).toEqual(runRecord);
    expect(nativeElement.querySelector('.raw-json')).not.toBeNull();
  });
});
