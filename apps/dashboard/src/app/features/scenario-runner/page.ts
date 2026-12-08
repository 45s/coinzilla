import { DOCUMENT, JsonPipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { ScenarioRunnerApi } from './api';
import { createBrowserActions } from '../../platform/browser-actions';
import { createReconnectingWebSocket } from '../../platform/reconnecting-websocket';
import { canReplayScenarioRun, countRawSearchMatches } from './core/run-policy';
import { scenarioRunnerReconnectDelayMs } from './core/reconnect-policy';
import { parseScenarioRunnerUpdateEvent } from './core/scenario-runner-event';
import { JsonTreeComponent } from './json-tree.component';
import { createScenarioRunnerApplication, type ScenarioCatalogEntry, type ScenarioProfileComparisonProgress, type ScenarioProfileComparisonResult, type ScenarioRunSnapshot } from './application';
import { createScenarioRunPresentation, type ScenarioRunPresentation, type ScenarioRunPresentationStep } from './core/create-scenario-run-presentation';
import type { ScenarioRunRecord, ScenarioTraceStep } from './core/run-contract';
import { createScenarioGraphSessionView, type ScenarioGraph, type ScenarioGraphSessionView, type ScenarioGraphTransition } from './core/graph-workspace';
import { createScenarioGraphLayout, type ScenarioGraphLayout } from './core/graph-layout';
import type { ScenarioGraphDefinition, ScenarioGraphSession, ScenarioRunProfile } from './core/workspace-contract';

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
  readonly selectedStrategyKey = signal('');
  readonly strategies = computed(() => {
    const strategiesByKey = new Map<string, string>();
    for (const item of this.catalog()) {
      strategiesByKey.set(item.strategyKey, item.strategyName);
    }
    return [...strategiesByKey.entries()].map(([key, name]) => ({ key, name }));
  });
  readonly filteredCatalog = computed(() => this.catalog().filter((item) =>
    item.strategyKey === this.selectedStrategyKey()));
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
  readonly graphs = signal<readonly ScenarioGraphDefinition[]>([]);
  readonly selectedGraphId = signal('');
  readonly graphName = signal('');
  readonly graphDefinitionJson = signal('{}');
  readonly profiles = signal<readonly ScenarioRunProfile[]>([]);
  readonly sessions = signal<readonly ScenarioGraphSession[]>([]);
  readonly graphSession = signal<ScenarioGraphSession | null>(null);
  readonly workspaceError = signal<string | null>(null);
  readonly profileName = signal('');
  readonly selectedProfileId = signal('');
  readonly profileReplaySequence = signal<ScenarioGraphSessionView['completedSteps']>([]);
  readonly profileError = signal<string | null>(null);
  readonly batchRunning = signal(false);
  readonly batchResults = signal<readonly ScenarioProfileComparisonResult[]>([]);
  readonly batchProgress = signal<ScenarioProfileComparisonProgress | null>(null);
  readonly selectedBatchProfileIds = signal<readonly string[]>([]);
  readonly graphStepRunning = signal(false);
  readonly graphCancelRequested = signal(false);
  private graphSessionOperationVersion = 0;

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
      this.graphs.set(workspace.graphs);
      this.profiles.set(workspace.profiles);
      this.sessions.set(workspace.sessions);
      this.workspaceError.set(workspace.workspaceError);
      const availableStrategyKeys = [...new Set(workspace.catalog.map((item) => item.strategyKey))];
      const selectedStrategyKey = availableStrategyKeys.includes(this.selectedStrategyKey())
        ? this.selectedStrategyKey()
        : availableStrategyKeys[0] ?? '';
      this.selectedStrategyKey.set(selectedStrategyKey);
      const selectedKey = selectedStrategyKey && workspace.catalog.some((item) =>
        item.catalogKey === this.catalogKey() && item.strategyKey === selectedStrategyKey)
        ? this.catalogKey()
        : this.defaultScenarioForStrategy(selectedStrategyKey)?.catalogKey ?? '';
      this.catalogKey.set(selectedKey);
      if (selectedKey) {
        this.selectedBatchProfileIds.set(this.comparableProfiles.map((profile) => profile.profileId));
        this.inputJson.set(this.application.selectScenario({ catalogKey: selectedKey }).inputJson);
        const savedGraph = this.findLatestGraph(selectedKey);
        this.selectedGraphId.set(savedGraph?.graphId ?? '');
        this.graphName.set(savedGraph?.name ?? '');
        this.graphDefinitionJson.set(JSON.stringify(savedGraph?.graph ?? this.selectedScenario?.graph ?? {}, null, 2));
        this.graphSession.set(this.findLatestSession(selectedKey));
        this.profileReplaySequence.set(this.graphSession()?.replaySequence ?? []);
        if (this.graphSession()) {
          this.inputJson.set(JSON.stringify(this.graphSession()?.input ?? {}, null, 2));
        }
      } else {
        this.selectedBatchProfileIds.set([]);
        this.inputJson.set('{}');
        this.selectedGraphId.set('');
        this.graphName.set('');
        this.graphDefinitionJson.set('{}');
        this.graphSession.set(null);
        this.profileReplaySequence.set([]);
      }
    } catch (error) {
      this.error.set(error instanceof Error ? error.message : 'Scenario catalogue unavailable.');
    } finally {
      this.loading.set(false);
    }
    if (this.graphSession()) {
      await this.refreshGraphSession();
    }
  }

  async refreshHistory(): Promise<void> {
    try {
      this.history.set(await this.application.loadHistory());
    } catch (error) {
      this.error.set(error instanceof Error ? error.message : 'Run history unavailable.');
    }
  }

  selectStrategy(value: string): void {
    const strategy = this.strategies().find((item) => item.key === value);
    this.selectedStrategyKey.set(strategy?.key ?? '');
    this.catalogKey.set('');
    this.inputJson.set('{}');
    this.run.set(null);
    this.trace.set([]);
    this.presentation.set(null);
    this.selectedStepId.set(null);
    this.selectedGraphTransitionId.set('');
    this.graphEventJson.set('{}');
    this.selectedGraphId.set('');
    this.graphName.set('');
    this.graphDefinitionJson.set('{}');
    this.graphSession.set(null);
    this.profileReplaySequence.set([]);
    this.selectedProfileId.set('');
    this.profileName.set('');
    this.selectedBatchProfileIds.set([]);
    this.profileError.set(null);
    this.error.set(null);
    const defaultScenario = this.defaultScenarioForStrategy(strategy?.key ?? '');
    if (defaultScenario) {
      this.selectScenario(defaultScenario.catalogKey);
    }
  }

  selectScenario(value: string): void {
    if (!this.filteredCatalog().some((item) => item.catalogKey === value)) {
      this.catalogKey.set('');
      return;
    }
    this.catalogKey.set(value);
    this.selectedBatchProfileIds.set(this.comparableProfiles.map((profile) => profile.profileId));
    this.inputJson.set(this.application.selectScenario({ catalogKey: value }).inputJson);
    this.run.set(null);
    this.trace.set([]);
    this.presentation.set(null);
    this.selectedStepId.set(null);
    this.selectedGraphTransitionId.set('');
    this.graphEventJson.set('{}');
    const savedGraph = this.findLatestGraph(value);
    this.selectedGraphId.set(savedGraph?.graphId ?? '');
    this.graphName.set(savedGraph?.name ?? '');
    this.graphDefinitionJson.set(JSON.stringify(savedGraph?.graph ?? this.selectedScenario?.graph ?? {}, null, 2));
    this.graphSession.set(this.findLatestSession(value));
    this.profileReplaySequence.set(this.graphSession()?.replaySequence ?? []);
    if (this.graphSession()) {
      this.inputJson.set(JSON.stringify(this.graphSession()?.input ?? {}, null, 2));
    }
    this.selectedProfileId.set('');
    this.profileName.set('');
  }

  private defaultScenarioForStrategy(strategyKey: string): ScenarioCatalogEntry | undefined {
    const strategyScenarios = this.catalog().filter((item) => item.strategyKey === strategyKey);
    return strategyScenarios.find((item) =>
      item.executable && item.executionStatus === 'EXECUTABLE') ?? strategyScenarios[0];
  }

  scenarioOptionLabel(item: ScenarioCatalogEntry): string {
    const graphScenarioPrefix = `${item.strategyKey}-RUNTIME-GRAPH-`;
    const scenarioNumber = item.id.startsWith(graphScenarioPrefix)
      ? item.id.slice(graphScenarioPrefix.length)
      : '';
    const shortId = /^\d+$/.test(scenarioNumber)
      ? `${item.strategyKey}${scenarioNumber.padStart(3, '0')}`
      : item.id;
    return `${shortId} — ${item.name}`;
  }

  getScenarioField(value: unknown, field: string): unknown {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      return undefined;
    }
    return (value as Readonly<Record<string, unknown>>)[field];
  }

  getScenarioSteps(value: unknown): readonly unknown[] {
    return Array.isArray(value) ? value : [];
  }

  updateGraphEvent(value: string): void {
    this.graphEventJson.set(value);
  }

  updateGraphName(value: string): void {
    this.graphName.set(value);
  }

  updateGraphDefinition(value: string): void {
    this.graphDefinitionJson.set(value);
  }

  selectGraph(graphId: string): void {
    const scenario = this.selectedScenario;
    if (!scenario) {
      this.selectedGraphId.set('');
      return;
    }
    if (!graphId) {
      this.selectedGraphId.set('');
      this.graphName.set('');
      this.graphDefinitionJson.set(JSON.stringify(scenario.graph ?? {}, null, 2));
      this.graphSession.set(this.findLatestSession(scenario.catalogKey));
      this.profileReplaySequence.set(this.graphSession()?.replaySequence ?? []);
      if (this.graphSession()) {
        void this.refreshGraphSession();
      }
      return;
    }
    let graph: ScenarioGraphDefinition;
    try {
      graph = this.application.selectGraph({
        catalogKey: scenario.catalogKey,
        graphId,
        graphs: this.graphs(),
      });
    } catch (error) {
      this.error.set(error instanceof Error ? error.message : 'The selected graph is not available for this scenario.');
      return;
    }
    this.selectedGraphId.set(graph.graphId);
    this.graphName.set(graph.name);
    this.graphDefinitionJson.set(JSON.stringify(graph.graph, null, 2));
    this.graphSession.set(this.findLatestSession(scenario.catalogKey));
    this.profileReplaySequence.set(this.graphSession()?.replaySequence ?? []);
    if (this.graphSession()) {
      void this.refreshGraphSession();
    }
  }

  async saveGraph(): Promise<void> {
    const scenario = this.selectedScenario;
    const name = this.graphName().trim();
    if (this.loading() || this.graphStepRunning() || this.graphCancelRequested()) {
      return;
    }
    this.loading.set(true);
    try {
      const saved = await this.application.saveGraph({
        catalogKey: scenario?.catalogKey ?? '',
        name,
        ...(this.selectedGraphId() ? { graphId: this.selectedGraphId() } : {}),
        graphJson: this.graphDefinitionJson(),
      });
      this.graphs.set([
        saved,
        ...this.graphs().filter((item) => item.graphId !== saved.graphId),
      ]);
      this.selectedGraphId.set(saved.graphId);
      this.graphName.set(saved.name);
      this.graphDefinitionJson.set(JSON.stringify(saved.graph, null, 2));
      this.graphSession.set(this.findLatestSession(scenario?.catalogKey ?? ''));
      this.profileReplaySequence.set(this.graphSession()?.replaySequence ?? []);
      this.profileError.set(null);
    } catch (error) {
      this.profileError.set(error instanceof Error ? error.message : 'Graph definition could not be saved.');
    } finally {
      this.loading.set(false);
    }
    if (this.graphSession()) {
      await this.refreshGraphSession();
    }
  }

  async duplicateGraph(): Promise<void> {
    const graph = this.selectedGraph;
    if (!graph || this.loading() || this.graphStepRunning() || this.graphCancelRequested()) {
      return;
    }
    this.selectedGraphId.set('');
    this.graphName.set(`${graph.name} copy`);
    await this.saveGraph();
  }

  async deleteGraph(): Promise<void> {
    const graph = this.selectedGraph;
    if (!graph || this.loading() || this.graphStepRunning() || this.graphCancelRequested() ||
        !this.browserActions.confirm(`Delete reusable graph "${graph.name}"? The backend rejects deletion while profiles or sessions reference it.`)) {
      return;
    }
    this.loading.set(true);
    try {
      await this.application.deleteGraph({ graphId: graph.graphId });
      this.graphs.set(this.graphs().filter((item) => item.graphId !== graph.graphId));
      this.selectedGraphId.set('');
      this.graphName.set('');
      this.graphDefinitionJson.set(JSON.stringify(this.selectedScenario?.graph ?? {}, null, 2));
      this.graphSession.set(this.findLatestSession(this.catalogKey()));
      this.profileReplaySequence.set(this.graphSession()?.replaySequence ?? []);
      this.profileError.set(null);
    } catch (error) {
      this.profileError.set(error instanceof Error ? error.message : 'Graph definition could not be deleted.');
    } finally {
      this.loading.set(false);
    }
  }

  updateProfileName(value: string): void {
    this.profileName.set(value);
  }

  async saveProfile(): Promise<void> {
    if (this.loading() || this.graphStepRunning() || this.graphCancelRequested()) {
      return;
    }
    const scenario = this.selectedScenario;
    const name = this.profileName().trim();
    if (!scenario || !name) {
      this.profileError.set('Select a scenario and enter a profile name.');
      return;
    }
    this.loading.set(true);
    try {
      const profile = await this.application.saveProfile({
        catalogKey: scenario.catalogKey,
        name,
        ...(this.selectedProfileId() ? { profileId: this.selectedProfileId() } : {}),
        graphId: this.selectedGraphId() || null,
        inputJson: this.inputJson(),
        replaySequence: this.graphSessionView?.completedSteps ?? [],
      });
      this.profiles.set([
        profile,
        ...this.profiles().filter((item) => item.profileId !== profile.profileId),
      ]);
      this.selectedBatchProfileIds.set([...new Set([...this.selectedBatchProfileIds(), profile.profileId])]);
      this.selectedProfileId.set(profile.profileId);
      this.profileError.set(null);
    } catch (error) {
      this.profileError.set(error instanceof Error ? error.message : 'Profile could not be saved.');
    } finally {
      this.loading.set(false);
    }
  }

  selectProfile(profileId: string): void {
    const profile = this.profiles().find((item) => item.profileId === profileId);
    if (!profile) {
      this.selectedProfileId.set('');
      return;
    }
    const scenario = this.catalog().find((item) =>
      item.registrationId === profile.registrationId && item.id === profile.scenarioId);
    if (!scenario) {
      this.profileError.set('The profile scenario is not present in the current backend catalogue.');
      return;
    }
    this.selectedStrategyKey.set(scenario.strategyKey);
    this.catalogKey.set(scenario.catalogKey);
    this.selectedBatchProfileIds.set(this.profiles()
      .filter((item) => item.registrationId === scenario.registrationId && item.scenarioId === scenario.id)
      .map((item) => item.profileId));
    this.selectedGraphId.set(profile.graphId ?? '');
    const savedGraph = this.graphs().find((item) => item.graphId === profile.graphId);
    this.graphName.set(savedGraph?.name ?? '');
    this.graphDefinitionJson.set(JSON.stringify(savedGraph?.graph ?? scenario.graph ?? {}, null, 2));
    this.inputJson.set(JSON.stringify(profile.input ?? {}, null, 2));
    this.profileReplaySequence.set(profile.replaySequence ?? []);
    this.graphSession.set(null);
    this.selectedProfileId.set(profile.profileId);
    this.profileName.set(profile.name);
    this.run.set(null);
    this.trace.set([]);
    this.presentation.set(null);
    this.profileError.set(null);
  }

  get scenarioSessions(): readonly ScenarioGraphSession[] {
    const scenario = this.selectedScenario;
    return scenario
      ? this.sessions().filter((session) =>
          session.registrationId === scenario.registrationId &&
          session.scenarioId === scenario.id &&
          (session.graphId ?? '') === this.selectedGraphId())
      : [];
  }

  get scenarioGraphs(): readonly ScenarioGraphDefinition[] {
    const scenario = this.selectedScenario;
    return scenario
      ? this.graphs().filter((graph) =>
          graph.registrationId === scenario.registrationId && graph.scenarioId === scenario.id)
      : [];
  }

  get comparableProfiles(): readonly ScenarioRunProfile[] {
    const scenario = this.selectedScenario;
    return scenario
      ? this.profiles().filter((profile) =>
          profile.registrationId === scenario.registrationId && profile.scenarioId === scenario.id)
      : [];
  }

  getBatchAssertionSummary(run: ScenarioRunRecord) {
    return createScenarioRunPresentation(run).assertionSummary;
  }

  async duplicateProfile(): Promise<void> {
    if (this.loading() || this.graphStepRunning() || this.graphCancelRequested()) {
      return;
    }
    const profile = this.profiles().find((item) => item.profileId === this.selectedProfileId());
    const scenario = this.selectedScenario;
    if (!profile || !scenario ||
        profile.registrationId !== scenario.registrationId || profile.scenarioId !== scenario.id) {
      this.profileError.set('Select a saved profile belonging to the current scenario before duplicating it.');
      return;
    }
    const name = `${profile.name} copy`;
    this.loading.set(true);
    try {
      const duplicate = await this.application.saveProfile({
        catalogKey: scenario.catalogKey,
        name,
        graphId: profile.graphId ?? null,
        inputJson: JSON.stringify(profile.input ?? {}),
        replaySequence: profile.replaySequence,
      });
      this.profiles.set([
        duplicate,
        ...this.profiles().filter((item) => item.profileId !== duplicate.profileId),
      ]);
      this.selectedProfileId.set(duplicate.profileId);
      this.profileName.set(duplicate.name);
      this.profileReplaySequence.set(duplicate.replaySequence ?? []);
      this.selectedBatchProfileIds.set([...new Set([...this.selectedBatchProfileIds(), duplicate.profileId])]);
      this.graphSession.set(null);
      this.profileError.set(null);
    } catch (error) {
      this.profileError.set(error instanceof Error ? error.message : 'Profile could not be duplicated.');
    } finally {
      this.loading.set(false);
    }
  }

  async deleteProfile(): Promise<void> {
    const profileId = this.selectedProfileId();
    const profile = this.profiles().find((item) => item.profileId === profileId);
    if (!profileId || this.loading() || this.graphStepRunning() || this.graphCancelRequested() ||
        !this.browserActions.confirm(`Delete saved profile "${profile?.name ?? profileId}"? This cannot be undone.`)) {
      return;
    }
    this.loading.set(true);
    try {
      await this.application.deleteProfile({ profileId });
      this.profiles.set(this.profiles().filter((item) => item.profileId !== profileId));
      this.selectedBatchProfileIds.set(this.selectedBatchProfileIds().filter((item) => item !== profileId));
      this.selectedProfileId.set('');
      this.profileName.set('');
      this.profileReplaySequence.set([]);
      this.profileError.set(null);
    } catch (error) {
      this.profileError.set(error instanceof Error ? error.message : 'Profile could not be deleted.');
    } finally {
      this.loading.set(false);
    }
  }

  toggleBatchProfile(profileId: string, checked: boolean): void {
    if (!this.comparableProfiles.some((profile) => profile.profileId === profileId)) {
      return;
    }
    const selected = new Set(this.selectedBatchProfileIds());
    if (checked) {
      selected.add(profileId);
    } else {
      selected.delete(profileId);
    }
    this.selectedBatchProfileIds.set([...selected]);
  }

  async compareSavedProfiles(): Promise<void> {
    const profileIds = this.selectedBatchProfileIds();
    if (profileIds.length < 2 || this.batchRunning() || this.loading() ||
        this.graphStepRunning() || this.graphCancelRequested()) {
      return;
    }
    this.batchRunning.set(true);
    this.loading.set(true);
    this.batchResults.set([]);
    this.batchProgress.set(null);
    this.error.set(null);
    try {
      this.batchResults.set(await this.application.compareSavedProfiles({
        catalogKey: this.catalogKey(),
        graphId: this.selectedGraphId() || null,
        profileIds,
        onProgress: (progress) => this.batchProgress.set(progress),
      }));
    } catch (error) {
      this.error.set(error instanceof Error ? error.message : 'Profile comparison failed.');
    } finally {
      this.batchRunning.set(false);
      this.loading.set(false);
    }
  }

  async createGraphSession(): Promise<void> {
    const scenario = this.selectedScenario;
    if (!scenario?.graph || scenario.executable !== true || this.loading()) {
      return;
    }
    this.error.set(null);
    this.loading.set(true);
    try {
      const session = await this.application.createGraphSession({
        catalogKey: scenario.catalogKey,
        graphId: this.selectedGraphId() || undefined,
        inputJson: this.inputJson(),
      });
      if (session.registrationId !== scenario.registrationId || session.scenarioId !== scenario.id) {
        throw new Error('Harvester returned a graph session for a different scenario.');
      }
      this.applyGraphSession(session);
      this.selectedProfileId.set('');
    } catch (error) {
      this.error.set(error instanceof Error ? error.message : 'Graph session creation failed.');
    } finally {
      this.loading.set(false);
    }
  }

  async createGraphSessionFromProfile(): Promise<void> {
    const scenario = this.selectedScenario;
    const profile = this.profiles().find((item) => item.profileId === this.selectedProfileId());
    if (!scenario?.graph || !profile || this.loading()) {
      return;
    }
    if (profile.registrationId !== scenario.registrationId || profile.scenarioId !== scenario.id) {
      this.profileError.set('The selected profile does not belong to the current scenario.');
      return;
    }
    this.error.set(null);
    this.loading.set(true);
    try {
      const session = await this.application.createGraphSessionFromProfile({ profileId: profile.profileId });
      if (session.registrationId !== scenario.registrationId || session.scenarioId !== scenario.id) {
        throw new Error('Harvester returned a graph session for a different scenario.');
      }
      this.applyGraphSession(session);
    } catch (error) {
      this.error.set(error instanceof Error ? error.message : 'Graph session creation from profile failed.');
    } finally {
      this.loading.set(false);
    }
  }

  selectGraphTransition(value: string): void {
    this.selectedGraphTransitionId.set(value);
    this.graphEventJson.set('{}');
  }

  async executeGraphStep(): Promise<void> {
    const scenario = this.selectedScenario;
    const transition = this.selectedGraphTransition;
    const session = this.graphSession();
    if (!scenario?.graph || !transition || !this.graphSessionView || !scenario.executable ||
        !session || this.loading() || this.graphStepRunning() || this.graphCancelRequested()) {
      return;
    }
    const operationVersion = ++this.graphSessionOperationVersion;
    this.error.set(null);
    this.graphStepRunning.set(true);
    this.loading.set(true);
    try {
      const result = await this.application.executeGraphStep({
        catalogKey: scenario.catalogKey,
        inputJson: this.inputJson(),
        session,
        graphId: this.selectedGraphId() || undefined,
        transitionId: transition.id,
        eventJson: this.graphEventJson(),
      });
      if (operationVersion === this.graphSessionOperationVersion) {
        this.applyGraphSession(result.session);
        if (result.runSnapshot) {
          this.applyRunSnapshot(result.runSnapshot);
        }
      }
    } catch (error) {
      if (operationVersion === this.graphSessionOperationVersion) {
        this.error.set(error instanceof Error ? error.message : 'Graph step execution failed.');
      }
    } finally {
      this.graphStepRunning.set(false);
      this.loading.set(false);
      if (this.graphCancelRequested()) {
        await this.refreshGraphSession();
        this.graphCancelRequested.set(false);
      }
    }
  }

  async refreshGraphSession(): Promise<void> {
    const sessionId = this.graphSession()?.sessionId;
    if (!sessionId || this.loading() || this.graphStepRunning()) {
      return;
    }
    this.loading.set(true);
    try {
      const session = await this.application.refreshGraphSession({ sessionId });
      this.applyGraphSession(session);
      if (session.latestRunId) {
        this.applyRunSnapshot(await this.application.refreshRun({ runId: session.latestRunId }));
      }
    } catch (error) {
      this.error.set(error instanceof Error ? error.message : 'Graph session refresh failed.');
    } finally {
      this.loading.set(false);
    }
  }

  async resetGraphSession(): Promise<void> {
    const session = this.graphSession();
    if (!session || this.loading() || this.graphStepRunning() || this.graphCancelRequested() ||
        session.status === 'RUNNING' ||
        !this.browserActions.confirm(`Reset graph session "${session.sessionId}" to its start node? Its saved replay path will be cleared.`)) {
      return;
    }
    this.loading.set(true);
    try {
      const updated = await this.application.resetGraphSession({ sessionId: session.sessionId });
      this.applyGraphSession(updated);
    } catch (error) {
      this.error.set(error instanceof Error ? error.message : 'Graph session reset failed.');
    } finally {
      this.loading.set(false);
    }
  }

  async cancelGraphSession(): Promise<void> {
    const session = this.graphSession();
    if (!session || this.graphCancelRequested() ||
        (!this.graphStepRunning() && session.status !== 'RUNNING')) {
      return;
    }
    const operationVersion = ++this.graphSessionOperationVersion;
    this.graphCancelRequested.set(true);
    try {
      const updated = await this.application.cancelGraphSession({ sessionId: session.sessionId });
      if (operationVersion === this.graphSessionOperationVersion) {
        this.applyGraphSession(updated);
      }
      if (!this.graphStepRunning()) {
        await this.refreshGraphSession();
      }
    } catch (error) {
      if (operationVersion === this.graphSessionOperationVersion) {
        this.error.set(error instanceof Error ? error.message : 'Graph session cancellation failed.');
      }
      if (!this.graphStepRunning()) {
        await this.refreshGraphSession();
      }
    } finally {
      if (!this.graphStepRunning()) {
        this.graphCancelRequested.set(false);
      }
    }
  }

  async deleteGraphSession(): Promise<void> {
    const session = this.graphSession();
    if (!session || this.loading() || this.graphStepRunning() || this.graphCancelRequested() ||
        session.status === 'RUNNING' ||
        !this.browserActions.confirm(`Delete graph session "${session.sessionId}"? Its saved session history will be removed.`)) {
      return;
    }
    this.loading.set(true);
    try {
      await this.application.deleteGraphSession({ sessionId: session.sessionId });
      this.sessions.set(this.sessions().filter((item) => item.sessionId !== session.sessionId));
      this.graphSession.set(null);
      this.profileReplaySequence.set([]);
    } catch (error) {
      this.error.set(error instanceof Error ? error.message : 'Graph session deletion failed.');
    } finally {
      this.loading.set(false);
    }
  }

  async selectGraphSession(sessionId: string): Promise<void> {
    if (this.loading() || this.graphStepRunning() || this.graphCancelRequested()) {
      return;
    }
    if (!sessionId) {
      this.graphSession.set(null);
      const profile = this.selectedProfile;
      this.profileReplaySequence.set(profile?.replaySequence ?? []);
      this.inputJson.set(JSON.stringify(
        profile?.input ?? this.selectedScenario?.defaultInput ?? {},
        null,
        2,
      ));
      return;
    }
    const session = this.sessions().find((item) => item.sessionId === sessionId);
    if (!session) {
      return;
    }
    this.applyGraphSession(session);
    await this.refreshGraphSession();
  }

  private applyGraphSession(session: ScenarioGraphSession): void {
    this.graphSession.set(session);
    this.selectedGraphId.set(session.graphId ?? '');
    const savedGraph = this.graphs().find((item) => item.graphId === session.graphId);
    this.graphName.set(savedGraph?.name ?? '');
    this.graphDefinitionJson.set(JSON.stringify(savedGraph?.graph ?? session.graph, null, 2));
    this.profileReplaySequence.set(session.replaySequence);
    this.inputJson.set(JSON.stringify(session.input ?? {}, null, 2));
    this.sessions.set([
      session,
      ...this.sessions().filter((item) => item.sessionId !== session.sessionId),
    ]);
  }

  private findLatestGraph(catalogKey: string): ScenarioGraphDefinition | null {
    const scenario = this.catalog().find((item) => item.catalogKey === catalogKey);
    if (!scenario) {
      return null;
    }
    return this.graphs()
      .filter((graph) =>
        graph.registrationId === scenario.registrationId && graph.scenarioId === scenario.id)
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))[0] ?? null;
  }

  private findLatestSession(catalogKey: string): ScenarioGraphSession | null {
    const scenario = this.catalog().find((item) => item.catalogKey === catalogKey);
    if (!scenario) {
      return null;
    }
    return this.sessions()
      .filter((session) =>
        session.registrationId === scenario.registrationId &&
        session.scenarioId === scenario.id &&
        (session.graphId ?? '') === this.selectedGraphId())
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))[0] ?? null;
  }

  updateInput(value: string): void {
    this.inputJson.set(value);
  }

  async execute(): Promise<void> {
    if (this.loading() || this.graphStepRunning() || this.graphCancelRequested()) {
      return;
    }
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
        const savedGraph = this.findLatestGraph(selected.catalogKey);
        this.selectedGraphId.set(savedGraph?.graphId ?? '');
        this.graphName.set(savedGraph?.name ?? '');
        this.graphDefinitionJson.set(JSON.stringify(savedGraph?.graph ?? selected.graph ?? {}, null, 2));
        this.graphSession.set(this.findLatestSession(selected.catalogKey));
        this.profileReplaySequence.set(this.graphSession()?.replaySequence ?? []);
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
    return this.filteredCatalog().find((item) => item.catalogKey === this.catalogKey());
  }

  get nextScenarios(): readonly ScenarioCatalogEntry[] {
    const selectedScenario = this.selectedScenario;
    if (!selectedScenario) {
      return [];
    }
    const nextScenarioIds = [
      ...(selectedScenario.nextScenarioId ? [selectedScenario.nextScenarioId] : []),
      ...(selectedScenario.nextScenarioIds ?? []),
    ];
    const seenScenarioIds = new Set<string>();
    return nextScenarioIds.flatMap((scenarioId) => {
      if (seenScenarioIds.has(scenarioId)) {
        return [];
      }
      seenScenarioIds.add(scenarioId);
      const nextScenario = this.filteredCatalog().find((item) => item.id === scenarioId);
      return nextScenario ? [nextScenario] : [];
    });
  }

  openNextScenario(catalogKey: string): void {
    const nextScenario = this.nextScenarios.find((item) => item.catalogKey === catalogKey);
    if (nextScenario) {
      this.selectScenario(nextScenario.catalogKey);
    }
  }

  get selectedGraph(): ScenarioGraphDefinition | null {
    return this.graphs().find((graph) => graph.graphId === this.selectedGraphId()) ?? null;
  }

  get activeGraph(): ScenarioGraph | null {
    return this.selectedGraph?.graph ?? this.selectedScenario?.graph ?? null;
  }

  get displayGraph(): ScenarioGraph | null {
    return this.graphSession()?.graph ?? this.activeGraph;
  }

  get selectedProfile(): ScenarioRunProfile | null {
    return this.profiles().find((profile) => profile.profileId === this.selectedProfileId()) ?? null;
  }

  get graphSessionView(): ScenarioGraphSessionView | null {
    const graph = this.graphSession()?.graph ?? this.activeGraph;
    return graph ? createScenarioGraphSessionView({
      graph,
      output: this.graphSession() ?? this.run()?.output,
      replaySequence: this.graphSession()?.replaySequence ?? this.profileReplaySequence(),
    }) : null;
  }

  readonly graphLayout = computed<ScenarioGraphLayout | null>(() => {
    const graph = this.displayGraph;
    if (!graph) {
      return null;
    }
    return createScenarioGraphLayout({
      graph,
      sessionView: this.graphSessionView ?? undefined,
    });
  });

  get selectedGraphTransition(): ScenarioGraphTransition | null {
    const transitions = this.graphSessionView?.availableTransitions ?? [];
    return transitions.find(({ id }) => id === this.selectedGraphTransitionId()) ?? transitions[0] ?? null;
  }

  get canExecuteGraphStep(): boolean {
    const run = this.run();
    const graph = this.graphSessionView;
    const sessionStatus = this.graphSession()?.status;
    const runFinished = sessionStatus
      ? sessionStatus !== 'RUNNING' && sessionStatus !== 'INTERRUPTED'
      : run === null || run.status === 'Completed';
    return this.selectedScenario?.executable === true && graph !== null &&
      this.graphSession() !== null && graph.availableTransitions.length > 0 && runFinished &&
      !this.loading() && !this.graphStepRunning() && !this.graphCancelRequested();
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

  async copyJson(value: unknown, label: string): Promise<void> {
    if (value === undefined) {
      return;
    }
    try {
      const content = typeof value === 'string'
        ? value
        : JSON.stringify(value, null, 2);
      if (content === undefined) {
        return;
      }
      await this.browserActions.copyText(content);
      this.copied.set(true);
      this.error.set(null);
    } catch (error) {
      this.error.set(error instanceof Error
        ? error.message
        : `${label} could not be copied.`);
    }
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
    const graph = this.activeGraph;
    if (graph && !this.graphSession()) {
      this.profileReplaySequence.set(createScenarioGraphSessionView({ graph, output: snapshot.run.output }).completedSteps);
    }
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
