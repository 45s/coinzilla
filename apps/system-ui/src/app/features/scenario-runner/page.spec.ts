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
  strategyKey: 'strategy-alpha',
  strategyName: 'Backend Strategy Alpha',
  id: 'RS-RUNTIME-GRAPH-001',
  name: 'Initial ADA BUY',
  layer: 'application',
  status: 'PUBLISHED',
  executionStatus: 'EXECUTABLE',
  executable: true,
  inputSchema: { type: 'object', required: ['input'], additionalProperties: false, properties: { input: { type: 'string' } } },
  defaultInput: { input: 'default' },
  description: 'Description supplied by the backend.',
  given: {
    businessSituation: 'Backend Strategy Alpha is configured and waiting for a market price.',
    configuration: { investment: '80', orderQuantity: '6' },
    initialState: { portfolio: { quantity: '2.5' }, openOrders: [] },
  },
  when: [{ type: 'BUY_FILL', quantity: '1.25' }],
  then: { portfolio: { quantity: '3.75' } },
  mustNot: ['live order'],
  metadata: { unknownField: { retained: true } },
  graph: { startNodeId: 'start', maxTransitions: 1, nodes: [{ id: 'start', kind: 'STATE' }, { id: 'done', kind: 'TERMINAL' }], transitions: [{ id: 'advance', from: 'start', to: 'done', eventType: 'MARKET_TICK' }] },
};
const blocked: ScenarioCatalogEntry = {
  ...executable,
  catalogKey: 'opaque-two::scenario-two',
  registrationId: 'opaque-two',
  strategyKey: 'strategy-beta',
  strategyName: 'Backend Strategy Beta',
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
    loadCatalog: ReturnType<typeof vi.fn>;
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

  it('defaults to the first backend-published strategy and filters scenarios by strategy metadata', () => {
    const scenarioSelector = nativeElement.querySelector<HTMLSelectElement>('.scenario-control select');
    const strategySelector = nativeElement.querySelector<HTMLSelectElement>('.strategy-control select');
    expect(strategySelector, 'The strategy control must remain available for switching strategies.').not.toBeNull();
    expect(strategySelector?.value, 'The first backend-published strategy must be selected by default.').toBe('strategy-alpha');
    expect(strategySelector?.querySelector('option[value=""]'), 'The strategy selector must not show a placeholder item.').toBeNull();
    expect(scenarioSelector?.disabled, 'Default strategy selection must immediately enable its scenario selector.').toBe(false);
    expect(scenarioSelector?.querySelectorAll('option')).toHaveLength(2);
    expect(scenarioSelector?.textContent).toContain('RS-RUNTIME-GRAPH-001 — Initial ADA BUY');
    expect(component.catalogKey(), 'The first executable scenario for the default strategy must be selected automatically.')
      .toBe(executable.catalogKey);
    expect(component.selectedScenario?.id).toBe(executable.id);
    expect(nativeElement.querySelector('input[type="search"]'), 'Scenario discovery must not add a search input.')
      .toBeNull();

    component.selectStrategy('strategy-beta');
    fixture.detectChanges();
    expect(component.catalogKey(), 'Changing strategy must select its first available backend scenario.')
      .toBe(blocked.catalogKey);
    expect(component.selectedScenario?.id).toBe(blocked.id);
    expect(component.run(), 'Changing strategy must clear prior run evidence.').toBeNull();
    expect(scenarioSelector?.querySelectorAll('option')).toHaveLength(2);
    expect(scenarioSelector?.textContent).toContain('Backend scenario two');
    expect(scenarioSelector?.textContent).not.toContain('Initial ADA BUY');
  });

  it('renders backend metadata and exposes only read-only scenario review controls', () => {
    component.selectStrategy('strategy-beta');
    component.selectScenario(blocked.catalogKey);
    fixture.detectChanges();

    expect(nativeElement.querySelector('.input-label'), 'Read-only DSR must not expose editable scenario input.').toBeNull();
    expect(nativeElement.querySelector('.scenario-overview-grid'), 'Scenario contract and canonical graph must use the compact overview layout.')
      .not.toBeNull();
    expect(nativeElement.querySelector('.scenario-contract-column')).not.toBeNull();
    expect(nativeElement.querySelector('.scenario-graph-column')).not.toBeNull();
    expect(nativeElement.querySelector('.graph-definition-editor'), 'Read-only DSR must not expose graph authoring.').toBeNull();
    expect(nativeElement.querySelector('.profile-workspace'), 'Read-only DSR must not expose saved profiles.').toBeNull();
    expect(nativeElement.querySelector('.graph-step-controls'), 'Read-only DSR must not expose manual graph sessions or steps.').toBeNull();
    expect(Array.from(nativeElement.querySelectorAll('button')).some((button) => button.textContent?.trim() === 'Run scenario'),
      'Read-only DSR must not expose a manual scenario execution action.').toBe(false);
    expect(nativeElement.textContent, 'The UI must explain the backend readiness blocker.').toContain('Backend has not registered an execution adapter.');

    component.selectStrategy('strategy-alpha');
    component.selectScenario(executable.catalogKey);
    fixture.detectChanges();
    expect(nativeElement.textContent, 'Backend-provided scenario descriptions must be visible.').toContain('Description supplied by the backend.');
    expect(nativeElement.textContent, 'Unknown backend metadata must remain inspectable.').toContain('unknownField');
  });


  it('renders both backend-published BUY-fill branches and selects each linked scenario', async () => {
    const fullFillScenario: ScenarioCatalogEntry = {
      ...executable,
      catalogKey: 'opaque-one::scenario-full-fill',
      id: 'RS-RUNTIME-GRAPH-003',
      name: 'Backend Strategy Alpha BUY fully filled',
    };
    const partialFillScenario: ScenarioCatalogEntry = {
      ...executable,
      catalogKey: 'opaque-one::scenario-partial-fill',
      id: 'RS-RUNTIME-GRAPH-004',
      name: 'Backend Strategy Alpha BUY partially filled',
    };
    const firstScenario = Object.assign({}, executable, {
      nextScenarioId: fullFillScenario.id,
      nextScenarioIds: [partialFillScenario.id],
    });
    apiGateway.loadCatalog.mockResolvedValue([
      firstScenario,
      fullFillScenario,
      partialFillScenario,
      blocked,
    ]);
    await component.loadCatalog();
    component.selectScenario(firstScenario.catalogKey);
    fixture.detectChanges();

    let nextButtons = nativeElement.querySelectorAll<HTMLButtonElement>('[aria-label^="Open next scenario:"]');
    expect(nextButtons, 'The initial BUY must expose both backend-published fill branches.').toHaveLength(2);
    expect(nextButtons.item(0)?.textContent, 'The first branch must retain the existing full-fill continuation.').toContain('RS-RUNTIME-GRAPH-003');
    expect(nextButtons.item(1)?.textContent, 'The second branch must expose the partial-fill continuation.').toContain('RS-RUNTIME-GRAPH-004');

    nextButtons.item(0)?.click();
    fixture.detectChanges();
    expect(component.selectedScenario?.id, 'The full-fill link must select its canonical scenario.').toBe('RS-RUNTIME-GRAPH-003');
    expect(component.run(), 'Changing scenarios must clear the previous run.').toBeNull();
    expect(component.graphSession(), 'Changing scenarios must not retain the previous graph session.').toBeNull();

    component.selectScenario(firstScenario.catalogKey);
    fixture.detectChanges();
    nextButtons = nativeElement.querySelectorAll<HTMLButtonElement>('[aria-label^="Open next scenario:"]');
    nextButtons.item(1)?.click();
    fixture.detectChanges();
    expect(component.selectedScenario?.id, 'The partial-fill link must select its canonical scenario.').toBe('RS-RUNTIME-GRAPH-004');
  });

  it('renders backend scenario IDs verbatim without interpreting their naming convention', () => {
    expect(component.scenarioOptionLabel({
      ...executable,
      strategyKey: 'strategy-alpha',
      id: 'RS-RUNTIME-GRAPH-2',
    })).toBe('RS-RUNTIME-GRAPH-2 — Initial ADA BUY');
    expect(component.scenarioOptionLabel({
      ...executable,
      strategyKey: 'strategy-beta',
      id: 'unrelated-opaque-id/7',
      name: 'Example scenario',
    })).toBe('unrelated-opaque-id/7 — Example scenario');
  });

  it('renders canonical Given, When, Then and forbidden outcomes for review', () => {
    component.selectStrategy('strategy-alpha');
    component.selectScenario(executable.catalogKey);
    fixture.detectChanges();

    expect(nativeElement.querySelector('[aria-label="Given initial state"]')?.textContent).toContain('2.5');
    expect(nativeElement.querySelector('.scenario-summary-card')?.textContent).toContain('Backend Strategy Alpha is configured and waiting for a market price.');
    expect(nativeElement.querySelector('[aria-label="Given initial state"]')?.textContent).toContain('orderQuantity');
    expect(nativeElement.querySelector('[aria-label="When business steps"]')?.textContent).toContain('BUY_FILL');
    expect(nativeElement.querySelector('[aria-label="Then expected outcome"]')?.textContent).toContain('3.75');
    expect(nativeElement.querySelector('[aria-label="Forbidden outcomes"]')?.textContent).toContain('live order');
  });
  it('shows generic execution, trace and assertion evidence without trading-specific projections', async () => {
    await component.selectHistory(runRecord.runId);
    fixture.detectChanges();

    const evidenceText = nativeElement.querySelector('.run-story')?.textContent ?? '';
    expect(evidenceText).toContain('A backend event');
    expect(evidenceText).toContain('A backend assertion');
    expect(evidenceText).toContain('1 / 1 passed');
    expect(evidenceText).toContain('Execution mode: simulation-only');
    expect(evidenceText).not.toContain('BUY');
    expect(evidenceText).not.toContain('SELL');
    expect(evidenceText).not.toContain('STOP');
    expect(evidenceText).not.toContain('Trading lifecycle');
    expect(evidenceText).not.toContain('Accounting / cycle');
  });

  it('renders backend graph nodes and directed transitions in a scrollable diagram', () => {
    component.selectStrategy('strategy-alpha');
    component.selectScenario(executable.catalogKey);
    fixture.detectChanges();

    const viewport = nativeElement.querySelector('[aria-label="Scrollable scenario graph diagram"]');
    const canvas = nativeElement.querySelector<SVGSVGElement>('.graph-canvas');
    expect(viewport, 'The graph diagram must be keyboard-focusable and scrollable.').toBeTruthy();
    expect(canvas, 'The canonical graph must be rendered as an SVG diagram.').toBeTruthy();
    expect(canvas?.querySelectorAll('.graph-node-visual'), 'Every backend-published graph node must appear in the diagram.').toHaveLength(executable.graph?.nodes.length ?? 0);
    expect(canvas?.querySelectorAll('.graph-edge'), 'Every backend-published graph transition must appear as a directed edge.').toHaveLength(executable.graph?.transitions.length ?? 0);
  });

  it('preserves complete unknown source fields in the technical inspector', async () => {
    await component.selectHistory(runRecord.runId);
    fixture.detectChanges();

    expect(nativeElement.querySelector('app-json-tree')).not.toBeNull();
    expect(JSON.parse(component.rawJson)).toEqual(runRecord);
    expect(nativeElement.querySelector('.raw-json')).not.toBeNull();
  });
});
