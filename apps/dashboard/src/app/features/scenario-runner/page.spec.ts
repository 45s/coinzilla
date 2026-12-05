import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ScenarioRunnerApi } from './api';
import type { ScenarioCatalogEntry } from './application';
import type { ScenarioRunRecord } from './core/run-contract';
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

describe('ScenarioRunnerComponent generic DTO client', () => {
  let component: ScenarioRunnerComponent;
  let nativeElement: HTMLElement;
  let fixture: ComponentFixture<ScenarioRunnerComponent>;
  let apiGateway: { submit: ReturnType<typeof vi.fn> };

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
    expect(runButton?.disabled).toBe(true);
    expect(inputEditor?.disabled).toBe(true);
    expect(nativeElement.textContent).toContain('Backend has not registered an execution adapter.');

    component.selectScenario(executable.catalogKey);
    fixture.detectChanges();
    expect(runButton?.disabled).toBe(false);
    expect(inputEditor?.disabled).toBe(false);
    expect(nativeElement.textContent).toContain('Description supplied by the backend.');
    expect(nativeElement.textContent).toContain('unknownField');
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

  it('renders the backend graph and submits one manually selected transition', async () => {
    fixture.detectChanges();
    expect(nativeElement.querySelector('.graph-workspace')).not.toBeNull();
    expect(nativeElement.textContent).toContain('Scenario graph');
    expect(nativeElement.textContent).toContain('MARKET_TICK');
    await component.executeGraphStep();
    expect(apiGateway.submit).toHaveBeenCalledWith({
      registrationId: executable.registrationId,
      scenarioId: executable.id,
      input: { input: 'default' },
      execution: {
        mode: 'graph',
        replaySequence: [],
        nextStep: { transitionId: 'advance', event: { type: 'MARKET_TICK' } },
      },
    });
  });

  it('preserves complete unknown source fields in the technical inspector', async () => {
    await component.selectHistory(runRecord.runId);
    fixture.detectChanges();

    expect(nativeElement.querySelector('app-json-tree')).not.toBeNull();
    expect(JSON.parse(component.rawJson)).toEqual(runRecord);
    expect(nativeElement.querySelector('.raw-json')).not.toBeNull();
  });
});
