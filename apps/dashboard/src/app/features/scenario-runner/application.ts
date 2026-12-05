import { createAiDebugPackage } from './core/create-ai-debug-package';
import { validateScenarioInput } from './core/validate-scenario-input';
import type { ScenarioRunRecord, ScenarioTraceStep } from './core/run-contract';
import type { ScenarioGraph, ScenarioGraphExecution } from './core/graph-workspace';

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
  cancel(runId: string): Promise<unknown>;
  replay(runId: string): Promise<ScenarioRunRecord>;
}

export interface ScenarioRunSnapshot {
  readonly run: ScenarioRunRecord;
  readonly trace: readonly ScenarioTraceStep[];
  readonly history: readonly ScenarioRunRecord[];
  readonly historyError: string | null;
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
      return { catalog: loadedCatalog, ...(await loadHistorySafely()) };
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

      const input: unknown = JSON.parse(inputJson);
      if (selectedScenario.inputSchema) {
        const validation = validateScenarioInput({ schema: selectedScenario.inputSchema, input });
        if (!validation.valid) {
          throw new Error(validation.errors.join('\n'));
        }
      }

      const acceptedRun = await gateway.submit({
        registrationId: selectedScenario.registrationId,
        scenarioId: selectedScenario.id,
        input,
        ...(execution === undefined ? {} : { execution }),
      });
      return refreshRun({ runId: acceptedRun.runId });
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
      const deadline = Date.now() + timeoutMs;
      while (true) {
        const run = await gateway.getRun(runId);
        if (['Completed', 'Failed', 'Cancelled', 'Timed out', 'Blocked'].includes(run.status)) {
          return createRunSnapshot({ run, ...(await loadHistorySafely()) });
        }
        if (Date.now() >= deadline) {
          throw new Error(`Scenario run "${runId}" did not reach a terminal state before the polling deadline.`);
        }
        await new Promise<void>((resolve) => setTimeout(resolve, pollIntervalMs));
      }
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
