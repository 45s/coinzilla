import { DOCUMENT, JsonPipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { ScenarioRunnerApi } from './api';
import { createBrowserActions } from '../../platform/browser-actions';
import { createReconnectingWebSocket } from '../../platform/reconnecting-websocket';
import { canReplayScenarioRun, countRawSearchMatches } from './core/run-policy';
import { scenarioRunnerReconnectDelayMs } from './core/reconnect-policy';
import { parseScenarioRunnerUpdateEvent } from './core/scenario-runner-event';
import { JsonTreeComponent } from './json-tree.component';
import { createScenarioRunnerApplication, type ScenarioCatalogEntry, type ScenarioRunSnapshot } from './application';
import { createScenarioRunPresentation, type ScenarioRunPresentation, type ScenarioRunPresentationStep } from './core/create-scenario-run-presentation';
import type { ScenarioRunRecord, ScenarioTraceStep } from './core/run-contract';
import { createScenarioGraphSessionView, createScenarioGraphStepExecution, type ScenarioGraphSessionView, type ScenarioGraphTransition } from './core/graph-workspace';

@Component({
  selector: 'app-scenario-runner',
  standalone: true,
  imports: [JsonPipe, JsonTreeComponent],
  templateUrl: './page.html',
  styleUrl: './page.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ScenarioRunnerComponent {
  private readonly api = inject(ScenarioRunnerApi);
  private readonly application = createScenarioRunnerApplication({ gateway: this.api });
  private readonly browserActions = createBrowserActions(inject(DOCUMENT));
  private readonly socketClient = createReconnectingWebSocket({
    createSocket: () => this.api.createEventSocket(),
    reconnectDelayMs: scenarioRunnerReconnectDelayMs,
    resetBackoffOnOpen: true,
    onOpen: (_socket, attempt) => {
      if (attempt > 0) {
        void this.refreshAfterEvent(this.run()?.runId);
      }
    },
    onMessage: (_socket, event) => {
      const runId = parseScenarioRunnerUpdateEvent(event.data);
      if (runId) {
        void this.refreshAfterEvent(runId);
      }
    },
  });

  readonly catalog = signal<readonly ScenarioCatalogEntry[]>([]);
  readonly history = signal<readonly ScenarioRunRecord[]>([]);
  readonly catalogKey = signal('');
  readonly run = signal<ScenarioRunRecord | null>(null);
  readonly trace = signal<readonly ScenarioTraceStep[]>([]);
  readonly presentation = signal<ScenarioRunPresentation | null>(null);
  readonly selectedStepId = signal<string | null>(null);
  readonly rawSearch = signal('');
  readonly inputJson = signal('{}');
  readonly error = signal<string | null>(null);
  readonly loading = signal(false);
  readonly copied = signal(false);
  readonly selectedGraphTransitionId = signal('');
  readonly graphEventJson = signal('{}');

  constructor() {
    void this.loadCatalog();
    this.socketClient.start();
  }

  ngOnDestroy(): void {
    this.socketClient.stop();
  }

  async loadCatalog(): Promise<void> {
    this.loading.set(true);
    this.error.set(null);
    try {
      const workspace = await this.application.loadWorkspace();
      this.catalog.set(workspace.catalog);
      this.history.set(workspace.history);
      this.error.set(workspace.historyError);
      const selectedKey = workspace.catalog.some((item) => item.catalogKey === this.catalogKey())
        ? this.catalogKey()
        : workspace.catalog[0]?.catalogKey ?? '';
      this.catalogKey.set(selectedKey);
      this.inputJson.set(this.application.selectScenario({ catalogKey: selectedKey }).inputJson);
    } catch (error) {
      this.error.set(error instanceof Error ? error.message : 'Scenario catalogue unavailable.');
    } finally {
      this.loading.set(false);
    }
  }

  async refreshHistory(): Promise<void> {
    try {
      this.history.set(await this.application.loadHistory());
    } catch (error) {
      this.error.set(error instanceof Error ? error.message : 'Run history unavailable.');
    }
  }

  selectScenario(value: string): void {
    this.catalogKey.set(value);
    this.inputJson.set(this.application.selectScenario({ catalogKey: value }).inputJson);
    this.run.set(null);
    this.trace.set([]);
    this.presentation.set(null);
    this.selectedStepId.set(null);
    this.selectedGraphTransitionId.set('');
    this.graphEventJson.set('{}');
  }

  updateGraphEvent(value: string): void {
    this.graphEventJson.set(value);
  }

  selectGraphTransition(value: string): void {
    this.selectedGraphTransitionId.set(value);
    this.graphEventJson.set('{}');
  }

  async executeGraphStep(): Promise<void> {
    const scenario = this.selectedScenario;
    const transition = this.selectedGraphTransition;
    const view = this.graphSessionView;
    if (!scenario?.graph || !transition || !view || !scenario.executable) {
      return;
    }
    this.error.set(null);
    this.loading.set(true);
    try {
      const execution = createScenarioGraphStepExecution({
        completedSteps: view.completedSteps,
        transition,
        eventJson: this.graphEventJson(),
      });
      const snapshot = await this.application.submitRun({
        catalogKey: this.catalogKey(),
        inputJson: this.inputJson(),
        execution,
      });
      this.applyRunSnapshot(snapshot);
    } catch (error) {
      this.error.set(error instanceof Error ? error.message : 'Graph step execution failed.');
    } finally {
      this.loading.set(false);
    }
  }

  updateInput(value: string): void {
    this.inputJson.set(value);
  }

  async execute(): Promise<void> {
    this.error.set(null);
    this.loading.set(true);
    try {
      const snapshot = await this.application.submitRun({
        catalogKey: this.catalogKey(),
        inputJson: this.inputJson(),
      });
      this.applyRunSnapshot(snapshot);
    } catch (error) {
      this.error.set(error instanceof Error ? error.message : 'Scenario execution failed.');
    } finally {
      this.loading.set(false);
    }
  }

  private async refreshAfterEvent(runId?: string): Promise<void> {
    try {
      const update = await this.application.refreshAfterEvent({
        runId,
        activeRunId: this.run()?.runId,
      });
      if (update.kind === 'run') {
        this.applyRunSnapshot(update.snapshot);
        return;
      }
      this.history.set(update.history);
    } catch (error) {
      this.error.set(error instanceof Error ? error.message : 'Missed run updates could not be recovered.');
    }
  }

  async refresh(runId = this.run()?.runId): Promise<void> {
    if (!runId) {
      return;
    }
    try {
      this.applyRunSnapshot(await this.application.refreshRun({ runId }));
    } catch (error) {
      this.error.set(error instanceof Error ? error.message : 'Run status refresh failed.');
    }
  }

  async selectHistory(runId: string): Promise<void> {
    try {
      const snapshot = await this.application.loadHistoryRun({ runId });
      const selected = this.catalog().find((item) =>
        item.registrationId === snapshot.run.registrationId && item.id === snapshot.run.scenarioId);
      if (selected) {
        this.catalogKey.set(selected.catalogKey);
      }
      this.inputJson.set(snapshot.inputJson);
      this.applyRunSnapshot(snapshot);
    } catch (error) {
      this.error.set(error instanceof Error ? error.message : 'Recorded run inputs could not be loaded.');
    }
  }

  async cancel(): Promise<void> {
    const runId = this.run()?.runId;
    if (!runId) {
      return;
    }
    try {
      this.applyRunSnapshot(await this.application.cancelRun({ runId }));
    } catch (error) {
      this.error.set(error instanceof Error ? error.message : 'Cancellation failed.');
    }
  }

  async replay(): Promise<void> {
    const runId = this.run()?.runId;
    if (!runId || !this.canReplay) {
      return;
    }
    this.loading.set(true);
    this.error.set(null);
    try {
      this.applyRunSnapshot(await this.application.replayRun({ runId }));
    } catch (error) {
      this.error.set(error instanceof Error ? error.message : 'Exact-revision replay failed.');
    } finally {
      this.loading.set(false);
    }
  }

  get canReplay(): boolean {
    return canReplayScenarioRun({ status: this.run()?.status ?? '' });
  }

  get selectedScenario(): ScenarioCatalogEntry | undefined {
    return this.catalog().find((item) => item.catalogKey === this.catalogKey());
  }

  get graphSessionView(): ScenarioGraphSessionView | null {
    const graph = this.selectedScenario?.graph;
    return graph ? createScenarioGraphSessionView({ graph, output: this.run()?.output }) : null;
  }

  get selectedGraphTransition(): ScenarioGraphTransition | null {
    const transitions = this.graphSessionView?.availableTransitions ?? [];
    return transitions.find(({ id }) => id === this.selectedGraphTransitionId()) ?? transitions[0] ?? null;
  }

  get canExecuteGraphStep(): boolean {
    const run = this.run();
    const graph = this.graphSessionView;
    const runFinished = run === null || run.status === 'Completed';
    return this.selectedScenario?.executable === true && graph !== null &&
      graph.availableTransitions.length > 0 && runFinished && !this.loading();
  }

  get selectedStep(): ScenarioRunPresentationStep | null {
    const current = this.presentation();
    const selectedId = this.selectedStepId();
    return current?.steps.find((step) => step.key === selectedId) ?? null;
  }

  get selectedStepJson(): string {
    const evidence = this.selectedStep?.sourceEvidence;
    return evidence === undefined ? '' : JSON.stringify(evidence, null, 2) ?? '';
  }

  get rawJson(): string {
    return this.presentation()?.rawJson ?? '';
  }

  get rawSearchMatches(): number | null {
    return countRawSearchMatches({ source: this.rawJson, query: this.rawSearch() });
  }

  selectStep(stepId: string): void {
    this.selectedStepId.set(stepId);
  }

  async copySelectedStepEvidence(): Promise<void> {
    if (!this.selectedStep) {
      return;
    }
    try {
      await this.browserActions.copyText(this.selectedStepJson);
      this.copied.set(true);
    } catch (error) {
      this.error.set(error instanceof Error ? error.message : 'Step evidence could not be copied.');
    }
  }

  async copyOriginalJson(): Promise<void> {
    if (!this.rawJson) {
      return;
    }
    try {
      await this.browserActions.copyText(this.rawJson);
      this.copied.set(true);
    } catch (error) {
      this.error.set(error instanceof Error ? error.message : 'Original JSON could not be copied.');
    }
  }

  downloadOriginalJson(): void {
    if (!this.rawJson) {
      return;
    }
    const runId = this.presentation()?.identity.runId ?? 'unknown';
    this.browserActions.downloadText(`scenario-run-${runId}.json`, this.rawJson);
  }

  async copyDebugPackage(): Promise<void> {
    const current = this.run();
    if (!current) {
      return;
    }
    this.copied.set(false);
    try {
      const packageText = this.application.createDebugPackage({
        run: current,
        trace: this.trace(),
        scenario: this.selectedScenario,
      });
      await this.browserActions.copyText(packageText);
      this.copied.set(true);
    } catch (error) {
      this.error.set(error instanceof Error ? error.message : 'Debug package could not be generated.');
    }
  }

  private applyRunSnapshot(snapshot: ScenarioRunSnapshot): void {
    this.run.set(snapshot.run);
    this.trace.set(snapshot.trace);
    const presentation = createScenarioRunPresentation(snapshot.run);
    this.presentation.set(presentation);
    this.selectedStepId.set(presentation.steps[0]?.key ?? null);
    this.rawSearch.set('');
    this.copied.set(false);
    this.history.set(snapshot.history);
    this.error.set(snapshot.historyError);
  }

  get debugText(): string {
    const current = this.run();
    return current ? this.application.createDebugPackage({
      run: current,
      trace: this.trace(),
      scenario: this.selectedScenario,
    }) : '';
  }
}
