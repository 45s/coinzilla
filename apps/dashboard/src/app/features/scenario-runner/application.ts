import { createAiDebugPackage } from './core/create-ai-debug-package';
import { validateScenarioInput } from './core/validate-scenario-input';
import type { ScenarioRunRecord, ScenarioTraceStep } from './core/run-contract';
import { createScenarioGraphSessionView, createScenarioGraphStepExecution, createScenarioGraphReplayExecution, type ScenarioGraph, type ScenarioGraphExecution, type ScenarioGraphReplayStep } from './core/graph-workspace';
import type { ScenarioGraphDefinition, ScenarioGraphSession, ScenarioRunProfile } from './core/workspace-contract';

export interface ScenarioInputSchema {
  readonly type: 'object';
  readonly required: readonly string[];
  readonly additionalProperties: boolean;
  readonly properties: Readonly<Record<string, {
    readonly type: string;
    readonly pattern?: string;
    readonly exclusiveMinimum?: string;
    readonly description?: string;
  }>>;
}

export interface ScenarioCatalogEntry {
  readonly catalogKey: string;
  /** Opaque routing token supplied by the API adapter. */
  readonly registrationId: string;
  readonly id: string;
  readonly name: string;
  readonly layer: string;
  readonly status: string;
  readonly executionStatus: string;
  readonly executable: boolean;
  readonly description?: string;
  readonly inputSchema?: ScenarioInputSchema;
  readonly defaultInput?: unknown;
  readonly metadata?: unknown;
  readonly details?: unknown;
  readonly given?: unknown;
  readonly when?: unknown;
  readonly then?: unknown;
  readonly mustNot?: unknown;
  readonly readinessReasons?: readonly string[];
  readonly graph?: ScenarioGraph;
}

export interface ScenarioRunnerGateway {
  loadCatalog(): Promise<readonly ScenarioCatalogEntry[]>;
  loadHistory(): Promise<readonly ScenarioRunRecord[]>;
  submit(input: {
    readonly registrationId: string;
    readonly scenarioId: string;
    readonly input: unknown;
    readonly execution?: ScenarioGraphExecution;
  }): Promise<ScenarioRunRecord>;
  getRun(runId: string): Promise<ScenarioRunRecord>;
  waitForRun?(input: { readonly runId: string; readonly timeoutMs?: number; readonly pollIntervalMs?: number }): Promise<ScenarioRunRecord>;
  cancel(runId: string): Promise<unknown>;
  replay(runId: string): Promise<ScenarioRunRecord>;
  listGraphs?(): Promise<readonly ScenarioGraphDefinition[]>;
  getGraph?(graphId: string): Promise<ScenarioGraphDefinition>;
  saveGraph?(input: { readonly graphId?: string; readonly name: string; readonly registrationId: string; readonly scenarioId: string; readonly graph: ScenarioGraph }): Promise<ScenarioGraphDefinition>;
  deleteGraph?(graphId: string): Promise<unknown>;
  listProfiles?(): Promise<readonly ScenarioRunProfile[]>;
  getProfile?(profileId: string): Promise<ScenarioRunProfile>;
  saveProfile?(input: { readonly profileId?: string; readonly name: string; readonly registrationId: string; readonly scenarioId: string; readonly graphId?: string | null; readonly input: unknown; readonly replaySequence?: readonly ScenarioGraphReplayStep[] }): Promise<ScenarioRunProfile>;
  deleteProfile?(profileId: string): Promise<unknown>;
  listSessions?(): Promise<readonly ScenarioGraphSession[]>;
  createSession?(input: { readonly registrationId: string; readonly scenarioId: string; readonly graphId?: string | null; readonly input: unknown }): Promise<ScenarioGraphSession>;
  createSessionFromProfile?(profileId: string): Promise<ScenarioGraphSession>;
  getSession?(sessionId: string): Promise<ScenarioGraphSession>;
  stepSession?(input: { readonly sessionId: string; readonly transitionId: string; readonly event: Readonly<Record<string, unknown>> }): Promise<ScenarioGraphSession>;
  resetSession?(sessionId: string): Promise<ScenarioGraphSession>;
  cancelSession?(sessionId: string): Promise<ScenarioGraphSession>;
  deleteSession?(sessionId: string): Promise<unknown>;
}

export interface ScenarioRunSnapshot {
  readonly run: ScenarioRunRecord;
  readonly trace: readonly ScenarioTraceStep[];
  readonly history: readonly ScenarioRunRecord[];
  readonly historyError: string | null;
}

export interface ScenarioProfileComparisonProgress {
  readonly completed: number;
  readonly total: number;
  readonly currentProfileId: string;
  readonly currentProfileName: string;
  readonly phase: 'RUNNING' | 'COMPLETED' | 'FAILED';
}

export interface ScenarioProfileComparisonResult {
  readonly profileId: string;
  readonly profileName: string;
  readonly run: ScenarioRunRecord | null;
  readonly error: string | null;
}

export interface ScenarioGraphStepResult {
  readonly session: ScenarioGraphSession;
  readonly runSnapshot: ScenarioRunSnapshot | null;
}

export interface ScenarioHistorySnapshot extends ScenarioRunSnapshot {
  readonly inputJson: string;
}

interface RunOutputEvidence {
  readonly trace?: readonly ScenarioTraceStep[];
  readonly expected?: unknown;
  readonly assertions?: unknown;
  readonly assertionResults?: unknown;
  readonly source?: unknown;
}

function extractRunTrace({ run }: { readonly run: ScenarioRunRecord }): readonly ScenarioTraceStep[] {
  const output = run.output as RunOutputEvidence | null;
  return Array.isArray(output?.trace) ? output.trace : [];
}

function createRunSnapshot({ run, history, historyError }: {
  readonly run: ScenarioRunRecord;
  readonly history: readonly ScenarioRunRecord[];
  readonly historyError: string | null;
}): ScenarioRunSnapshot {
  return { run, trace: extractRunTrace({ run }), history, historyError };
}

function parseScenarioInput({ scenario, inputJson }: {
  readonly scenario: ScenarioCatalogEntry;
  readonly inputJson: string;
}): unknown {
  const input: unknown = JSON.parse(inputJson);
  if (scenario.inputSchema) {
    const validation = validateScenarioInput({ schema: scenario.inputSchema, input });
    if (!validation.valid) {
      throw new Error(validation.errors.join('\n'));
    }
  }
  return input;
}

function parseScenarioGraphJson({ graphJson }: { readonly graphJson: string }): ScenarioGraph {
  let parsed: unknown;
  try {
    parsed = JSON.parse(graphJson);
  } catch {
    throw new Error('Graph definition JSON is invalid.');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new TypeError('Graph definition must be a JSON object.');
  }
  return parsed as ScenarioGraph;
}

function findScenario({ catalog, catalogKey }: {
  readonly catalog: readonly ScenarioCatalogEntry[];
  readonly catalogKey: string;
}): ScenarioCatalogEntry | undefined {
  return catalog.find((item) => item.catalogKey === catalogKey);
}

export function createScenarioRunnerApplication({ gateway }: {
  readonly gateway: ScenarioRunnerGateway;
}) {
  let catalog: readonly ScenarioCatalogEntry[] = [];
  let catalogLoaded = false;
  let historyCache: readonly ScenarioRunRecord[] = [];

  async function loadCatalog(): Promise<readonly ScenarioCatalogEntry[]> {
    catalog = await gateway.loadCatalog();
    catalogLoaded = true;
    return catalog;
  }

  async function loadHistory(): Promise<readonly ScenarioRunRecord[]> {
    historyCache = await gateway.loadHistory();
    return historyCache;
  }

  async function loadWorkspaceResources(): Promise<{
    readonly graphs: readonly ScenarioGraphDefinition[];
    readonly profiles: readonly ScenarioRunProfile[];
    readonly sessions: readonly ScenarioGraphSession[];
    readonly workspaceError: string | null;
  }> {
    if (!gateway.listGraphs || !gateway.listProfiles || !gateway.listSessions) {
      return { graphs: [], profiles: [], sessions: [], workspaceError: 'Persistent DSR workspace API is unavailable.' };
    }
    try {
      const [graphs, profiles, sessions] = await Promise.all([
        gateway.listGraphs(),
        gateway.listProfiles(),
        gateway.listSessions(),
      ]);
      return { graphs, profiles, sessions, workspaceError: null };
    } catch (error) {
      return {
        graphs: [],
        profiles: [],
        sessions: [],
        workspaceError: error instanceof Error ? error.message : 'Persistent DSR workspace is unavailable.',
      };
    }
  }

  async function loadHistorySafely(): Promise<{
    readonly history: readonly ScenarioRunRecord[];
    readonly historyError: string | null;
  }> {
    try {
      return { history: await loadHistory(), historyError: null };
    } catch (error) {
      return {
        history: historyCache,
        historyError: error instanceof Error ? error.message : 'Run history unavailable.',
      };
    }
  }

  async function refreshRun({ runId }: { readonly runId: string }): Promise<ScenarioRunSnapshot> {
    const run = await gateway.getRun(runId);
    return createRunSnapshot({ run, ...(await loadHistorySafely()) });
  }

  return Object.freeze({
    selectScenario({ catalogKey }: { readonly catalogKey: string }) {
      const selectedScenario = findScenario({ catalog, catalogKey });
      return { inputJson: JSON.stringify(selectedScenario?.defaultInput ?? {}, null, 2) };
    },

    async loadWorkspace() {
      const loadedCatalog = await loadCatalog();
      return {
        catalog: loadedCatalog,
        ...(await loadHistorySafely()),
        ...(await loadWorkspaceResources()),
      };
    },

    async loadHistory() {
      return loadHistory();
    },

    async refreshAfterEvent({ runId, activeRunId }: {
      readonly runId?: string;
      readonly activeRunId?: string;
    }) {
      if (runId && runId === activeRunId) {
        return { kind: 'run' as const, snapshot: await refreshRun({ runId }) };
      }
      return { kind: 'history' as const, history: await loadHistory() };
    },

    async submitRun({ catalogKey, inputJson, execution }: {
      readonly catalogKey: string;
      readonly inputJson: string;
      readonly execution?: ScenarioGraphExecution;
    }): Promise<ScenarioRunSnapshot> {
      if (!catalogLoaded) {
        await loadCatalog();
      }
      const selectedScenario = findScenario({ catalog, catalogKey });
      if (!selectedScenario) {
        throw new Error('The selected scenario is not present in the current backend catalogue.');
      }
      if (selectedScenario.executable !== true || selectedScenario.executionStatus !== 'EXECUTABLE') {
        throw new Error('The selected scenario is not executable.');
      }

      const input = parseScenarioInput({ scenario: selectedScenario, inputJson });

      const acceptedRun = await gateway.submit({
        registrationId: selectedScenario.registrationId,
        scenarioId: selectedScenario.id,
        input,
        ...(execution === undefined ? {} : { execution }),
      });
      return refreshRun({ runId: acceptedRun.runId });
    },

    async loadGraphs(): Promise<readonly ScenarioGraphDefinition[]> {
      if (!gateway.listGraphs) {
        throw new Error('Persistent DSR graph library API is unavailable.');
      }
      return gateway.listGraphs();
    },

    selectGraph({ catalogKey, graphId, graphs }: {
      readonly catalogKey: string;
      readonly graphId: string;
      readonly graphs: readonly ScenarioGraphDefinition[];
    }): ScenarioGraphDefinition {
      const scenario = findScenario({ catalog, catalogKey });
      const graph = graphs.find((item) => item.graphId === graphId);
      if (!scenario || !graph ||
          graph.registrationId !== scenario.registrationId ||
          graph.scenarioId !== scenario.id) {
        throw new Error('The selected graph does not belong to the current scenario.');
      }
      return graph;
    },

    async saveGraph({ catalogKey, name, graphId, graphJson }: {
      readonly catalogKey: string;
      readonly name: string;
      readonly graphId?: string;
      readonly graphJson: string;
    }): Promise<ScenarioGraphDefinition> {
      if (!catalogLoaded) {
        await loadCatalog();
      }
      const scenario = findScenario({ catalog, catalogKey });
      if (!scenario || scenario.executable !== true || !scenario.graph || !gateway.saveGraph) {
        throw new Error('The selected scenario cannot be used as a reusable graph executor.');
      }
      return gateway.saveGraph({
        ...(graphId === undefined ? {} : { graphId }),
        name: name.trim(),
        registrationId: scenario.registrationId,
        scenarioId: scenario.id,
        graph: parseScenarioGraphJson({ graphJson }),
      });
    },

    async deleteGraph({ graphId }: { readonly graphId: string }): Promise<void> {
      if (!gateway.deleteGraph) {
        throw new Error('Persistent DSR graph library API is unavailable.');
      }
      await gateway.deleteGraph(graphId);
    },

    async loadProfiles(): Promise<readonly ScenarioRunProfile[]> {
      if (!gateway.listProfiles) {
        throw new Error('Persistent DSR profile API is unavailable.');
      }
      return gateway.listProfiles();
    },

    async saveProfile({ catalogKey, name, profileId, graphId, inputJson, replaySequence }: {
      readonly catalogKey: string;
      readonly name: string;
      readonly profileId?: string;
      readonly graphId?: string | null;
      readonly inputJson: string;
      readonly replaySequence?: readonly ScenarioGraphReplayStep[];
    }): Promise<ScenarioRunProfile> {
      if (!catalogLoaded) {
        await loadCatalog();
      }
      const scenario = findScenario({ catalog, catalogKey });
      if (!scenario || scenario.executable !== true || !gateway.saveProfile) {
        throw new Error('The selected scenario cannot be saved as a persistent profile.');
      }
      const input = parseScenarioInput({ scenario, inputJson });
      return gateway.saveProfile({
        ...(profileId === undefined ? {} : { profileId }),
        name,
        registrationId: scenario.registrationId,
        scenarioId: scenario.id,
        ...(graphId == null ? {} : { graphId }),
        input,
        replaySequence: replaySequence ?? [],
      });
    },

    async deleteProfile({ profileId }: { readonly profileId: string }): Promise<void> {
      if (!gateway.deleteProfile) {
        throw new Error('Persistent DSR profile API is unavailable.');
      }
      await gateway.deleteProfile(profileId);
    },

    async createGraphSession({ catalogKey, graphId, inputJson }: {
      readonly catalogKey: string;
      readonly graphId?: string | null;
      readonly inputJson: string;
    }): Promise<ScenarioGraphSession> {
      if (!catalogLoaded) {
        await loadCatalog();
      }
      const scenario = findScenario({ catalog, catalogKey });
      if (!scenario || scenario.executable !== true || !scenario.graph || !gateway.createSession) {
        throw new Error('The selected scenario does not support executable graph sessions.');
      }
      return gateway.createSession({
        registrationId: scenario.registrationId,
        scenarioId: scenario.id,
        ...(graphId == null ? {} : { graphId }),
        input: parseScenarioInput({ scenario, inputJson }),
      });
    },

    async executeGraphStep({
      catalogKey,
      graphId,
      inputJson,
      session,
      profileId,
      transitionId,
      eventJson,
    }: {
      readonly catalogKey: string;
      readonly graphId?: string | null;
      readonly inputJson: string;
      readonly session: ScenarioGraphSession | null;
      readonly profileId?: string;
      readonly transitionId: string;
      readonly eventJson: string;
    }): Promise<ScenarioGraphStepResult> {
      if (!catalogLoaded) {
        await loadCatalog();
      }
      const scenario = findScenario({ catalog, catalogKey });
      if (!scenario || scenario.executable !== true || !scenario.graph) {
        throw new Error('The selected scenario does not support executable graph sessions.');
      }
      let activeSession = session;
      if (!activeSession) {
        if (profileId) {
          if (!gateway.createSessionFromProfile || !gateway.listProfiles) {
            throw new Error('Persistent DSR graph session API is unavailable.');
          }
          const profile = (await gateway.listProfiles()).find((item) => item.profileId === profileId);
          if (!profile || profile.registrationId !== scenario.registrationId || profile.scenarioId !== scenario.id ||
              (graphId !== undefined && profile.graphId !== graphId)) {
            throw new Error('The selected profile does not belong to the current graph and scenario.');
          }
          activeSession = await gateway.createSessionFromProfile(profileId);
        } else {
          if (!gateway.createSession) {
            throw new Error('Persistent DSR graph session API is unavailable.');
          }
          activeSession = await gateway.createSession({
            registrationId: scenario.registrationId,
            scenarioId: scenario.id,
            ...(graphId == null ? {} : { graphId }),
            input: parseScenarioInput({ scenario, inputJson }),
          });
        }
      }
      if (activeSession.registrationId !== scenario.registrationId || activeSession.scenarioId !== scenario.id ||
          (graphId !== undefined && activeSession.graphId !== graphId)) {
        throw new Error('The selected graph session does not belong to the current graph and scenario.');
      }
      const view = createScenarioGraphSessionView({
        graph: activeSession.graph,
        output: activeSession,
      });
      const transition = view.availableTransitions.find((item) => item.id === transitionId);
      if (!transition) {
        throw new Error('The selected graph transition is not available from the current backend session state.');
      }
      const step = createScenarioGraphStepExecution({
        graphId: activeSession.graphId,
        graph: activeSession.graph,
        completedSteps: view.completedSteps,
        transition,
        eventJson,
      });
      if (!gateway.stepSession) {
        throw new Error('Persistent DSR graph session API is unavailable.');
      }
      const updatedSession = await gateway.stepSession({
        sessionId: activeSession.sessionId,
        transitionId: step.nextStep.transitionId,
        event: step.nextStep.event,
      });
      const runSnapshot = updatedSession.latestRunId
        ? await refreshRun({ runId: updatedSession.latestRunId })
        : null;
      return { session: updatedSession, runSnapshot };
    },

    async compareSavedProfiles({ catalogKey, graphId, profileIds, replaySequence, onProgress }: {
      readonly catalogKey: string;
      readonly graphId?: string | null;
      readonly profileIds?: readonly string[];
      readonly replaySequence?: readonly ScenarioGraphReplayStep[];
      readonly onProgress?: (progress: ScenarioProfileComparisonProgress) => void;
    }): Promise<readonly ScenarioProfileComparisonResult[]> {
      if (!catalogLoaded) {
        await loadCatalog();
      }
      const scenario = findScenario({ catalog, catalogKey });
      if (!scenario || scenario.executable !== true || !scenario.graph ||
          !gateway.listProfiles || !gateway.waitForRun) {
        throw new Error('Saved-profile comparison is unavailable for the selected scenario.');
      }
      const selectedGraphId = graphId ?? null;
      const availableProfiles = (await gateway.listProfiles()).filter((profile) =>
        profile.registrationId === scenario.registrationId &&
        profile.scenarioId === scenario.id &&
        (profile.graphId ?? null) === selectedGraphId);
      const graph = selectedGraphId
        ? (await gateway.getGraph?.(selectedGraphId) ??
          (await gateway.listGraphs?.() ?? []).find((item) => item.graphId === selectedGraphId))
        : undefined;
      const selectedGraph = graph?.graph ?? scenario.graph;
      if (!selectedGraph) {
        throw new Error('The selected reusable graph is unavailable.');
      }
      const selectedIds = profileIds ?? availableProfiles.map((profile) => profile.profileId);
      if (!Array.isArray(selectedIds) || selectedIds.length < 2 ||
          selectedIds.length > 100 ||
          selectedIds.some((profileId) => typeof profileId !== 'string' || !profileId.trim()) ||
          new Set(selectedIds).size !== selectedIds.length) {
        throw new Error('Select at least two unique saved profiles for batch comparison.');
      }
      const selectedProfiles = selectedIds.map((profileId) =>
        availableProfiles.find((profile) => profile.profileId === profileId));
      if (selectedProfiles.some((profile) => profile === undefined)) {
        throw new Error('A selected profile is missing or does not belong to the current scenario.');
      }
      const profiles = selectedProfiles.filter((profile): profile is ScenarioRunProfile => profile !== undefined);
      const results: ScenarioProfileComparisonResult[] = [];
      const notifyProgress = (profile: ScenarioRunProfile, phase: ScenarioProfileComparisonProgress['phase']) => {
        onProgress?.({
          completed: results.length,
          total: profiles.length,
          currentProfileId: profile.profileId,
          currentProfileName: profile.name,
          phase,
        });
      };
      for (const profile of profiles) {
        notifyProgress(profile, 'RUNNING');
        try {
          const profileReplaySequence = replaySequence ?? profile.replaySequence ?? [];
          if (profileReplaySequence.length === 0) {
            throw new Error('Execute a graph path before comparing input profiles, or select a profile with a saved legacy path.');
          }
          const execution = createScenarioGraphReplayExecution({
            graphId: selectedGraphId,
            graph: selectedGraph,
            replaySequence: profileReplaySequence,
          });
          const accepted = await gateway.submit({
            registrationId: scenario.registrationId,
            scenarioId: scenario.id,
            input: profile.input,
            ...(execution === undefined ? {} : { execution }),
          });
          const run = await gateway.waitForRun({ runId: accepted.runId });
          results.push({ profileId: profile.profileId, profileName: profile.name, run, error: null });
          notifyProgress(profile, 'COMPLETED');
        } catch (error) {
          results.push({
            profileId: profile.profileId,
            profileName: profile.name,
            run: null,
            error: error instanceof Error ? error.message : 'Profile execution failed.',
          });
          notifyProgress(profile, 'FAILED');
        }
      }
      return Object.freeze(results);
    },

    async createGraphSessionFromProfile({ profileId }: { readonly profileId: string }): Promise<ScenarioGraphSession> {
      if (!gateway.createSessionFromProfile) {
        throw new Error('Persistent DSR graph session API is unavailable.');
      }
      return gateway.createSessionFromProfile(profileId);
    },

    async refreshGraphSession({ sessionId }: { readonly sessionId: string }): Promise<ScenarioGraphSession> {
      if (!gateway.getSession) {
        throw new Error('Persistent DSR graph session API is unavailable.');
      }
      return gateway.getSession(sessionId);
    },

    async stepGraphSession({ sessionId, transitionId, event }: {
      readonly sessionId: string;
      readonly transitionId: string;
      readonly event: Readonly<Record<string, unknown>>;
    }): Promise<ScenarioGraphSession> {
      if (!gateway.stepSession) {
        throw new Error('Persistent DSR graph session API is unavailable.');
      }
      return gateway.stepSession({ sessionId, transitionId, event });
    },

    async resetGraphSession({ sessionId }: { readonly sessionId: string }): Promise<ScenarioGraphSession> {
      if (!gateway.resetSession) {
        throw new Error('Persistent DSR graph session API is unavailable.');
      }
      return gateway.resetSession(sessionId);
    },

    async deleteGraphSession({ sessionId }: { readonly sessionId: string }): Promise<void> {
      if (!gateway.deleteSession) {
        throw new Error('Persistent DSR graph session API is unavailable.');
      }
      await gateway.deleteSession(sessionId);
    },

    async cancelGraphSession({ sessionId }: { readonly sessionId: string }): Promise<ScenarioGraphSession> {
      if (!gateway.cancelSession) {
        throw new Error('Persistent DSR graph session API is unavailable.');
      }
      return gateway.cancelSession(sessionId);
    },

    async waitForRun({ runId, timeoutMs = 35_000, pollIntervalMs = 250 }: {
      readonly runId: string;
      readonly timeoutMs?: number;
      readonly pollIntervalMs?: number;
    }): Promise<ScenarioRunSnapshot> {
      if (!Number.isFinite(timeoutMs) || timeoutMs < 0 ||
          !Number.isFinite(pollIntervalMs) || pollIntervalMs < 0) {
        throw new RangeError('Scenario run polling bounds must be non-negative finite numbers.');
      }
      if (!gateway.waitForRun) {
        const run = await gateway.getRun(runId);
        if (!['Completed', 'Failed', 'Cancelled', 'Timed out', 'Blocked'].includes(run.status)) {
          throw new Error('The Scenario Runner gateway does not support waiting for terminal run status.');
        }
        return createRunSnapshot({ run, ...(await loadHistorySafely()) });
      }
      const run = await gateway.waitForRun({ runId, timeoutMs, pollIntervalMs });
      return createRunSnapshot({ run, ...(await loadHistorySafely()) });
    },

    async refreshRun({ runId }: { readonly runId: string }) {
      return refreshRun({ runId });
    },

    async cancelRun({ runId }: { readonly runId: string }) {
      await gateway.cancel(runId);
      return refreshRun({ runId });
    },

    async replayRun({ runId }: { readonly runId: string }) {
      const replay = await gateway.replay(runId);
      return refreshRun({ runId: replay.runId });
    },

    async loadHistoryRun({ runId }: { readonly runId: string }): Promise<ScenarioHistorySnapshot> {
      const snapshot = await refreshRun({ runId });
      return { ...snapshot, inputJson: JSON.stringify(snapshot.run.input ?? {}, null, 2) };
    },

    createDebugPackage({ run, trace, scenario }: {
      readonly run: ScenarioRunRecord;
      readonly trace: readonly ScenarioTraceStep[];
      readonly scenario?: ScenarioCatalogEntry;
    }): string {
      const output = run.output as RunOutputEvidence | null;
      return createAiDebugPackage({
        run,
        trace,
        scenario,
        expected: output?.expected,
        assertionResults: output?.assertionResults ?? output?.assertions,
        metadata: {
          executionSource: output?.source,
          codeRevision: run.sourceRevision ?? 'unavailable',
          scenarioSchema: scenario?.inputSchema,
          catalogSnapshotProvenance: scenario
            ? 'current-catalog-at-export-time-not-verified-as-run-time'
            : 'unavailable',
        },
      });
    },
  });
}
