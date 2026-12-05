import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ScenarioRunnerApi } from './api';
import type { ScenarioCatalogEntry } from './application';
import type { ScenarioRunRecord } from './core/run-contract';
import type { ScenarioGraphSession, ScenarioRunProfile } from './core/workspace-contract';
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
    createSession: ReturnType<typeof vi.fn>;
    createSessionFromProfile: ReturnType<typeof vi.fn>;
    saveProfile: ReturnType<typeof vi.fn>;
    stepSession: ReturnType<typeof vi.fn>;
  };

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
      listProfiles: vi.fn().mockResolvedValue([profileRecord]),
      saveProfile: vi.fn().mockImplementation((input: {
      readonly name: string;
      readonly registrationId: string;
      readonly scenarioId: string;
      readonly input: unknown;
      readonly replaySequence: ScenarioRunProfile['replaySequence'];
    }) => Promise.resolve({
      ...profileRecord,
      profileId: 'profile-2',
      name: input.name,
      registrationId: input.registrationId,
      scenarioId: input.scenarioId,
      input: input.input,
      replaySequence: input.replaySequence,
    })),
      deleteProfile: vi.fn().mockResolvedValue(undefined),
      listSessions: vi.fn().mockResolvedValue([]),
      createSession: vi.fn().mockResolvedValue(sessionRecord),
      createSessionFromProfile: vi.fn().mockResolvedValue(sessionRecord),
      getSession: vi.fn().mockResolvedValue(sessionRecord),
      stepSession: vi.fn().mockResolvedValue({
        ...sessionRecord,
        status: 'PAUSED',
        currentNodeId: 'done',
        replaySequence: [{ transitionId: 'advance', event: { type: 'MARKET_TICK' } }],
        latestRunId: runRecord.runId,
        latestRunStatus: 'Completed',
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

    const runButton = nativeElement.querySelector<HTMLButtonElement>('.actions button');
    const inputEditor = nativeElement.querySelector<HTMLTextAreaElement>('.input-label textarea');
    expect(runButton?.disabled, 'A backend-blocked scenario must not allow ordinary execution.').toBe(true);
    expect(inputEditor?.disabled, 'A backend-blocked scenario must not allow editing an executable input.').toBe(true);
    expect(nativeElement.textContent, 'The UI must explain the backend readiness blocker.').toContain('Backend has not registered an execution adapter.');

    component.selectScenario(executable.catalogKey);
    fixture.detectChanges();
    const readyRunButton = nativeElement.querySelector<HTMLButtonElement>('.actions button');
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

  it('preserves complete unknown source fields in the technical inspector', async () => {
    await component.selectHistory(runRecord.runId);
    fixture.detectChanges();

    expect(nativeElement.querySelector('app-json-tree')).not.toBeNull();
    expect(JSON.parse(component.rawJson)).toEqual(runRecord);
    expect(nativeElement.querySelector('.raw-json')).not.toBeNull();
  });
});
