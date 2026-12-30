import type { ScenarioGraph, ScenarioGraphReplayStep } from './graph-workspace';

/** Opaque, reusable profile owned by the Harvester Scenario Runner workspace. */
export interface ScenarioRunProfile {
  readonly profileId: string;
  readonly name: string;
  readonly registrationId: string;
  readonly scenarioId: string;
  readonly graphId?: string | null;
  readonly input: unknown;
  readonly replaySequence?: readonly ScenarioGraphReplayStep[];
  readonly currentNodeId?: string;
  readonly updatedAt: string;
}

/** Durable server-owned graph session; all transitions and evidence are validated by Harvester. */
export interface ScenarioGraphSession {
  readonly sessionId: string;
  readonly registrationId: string;
  readonly scenarioId: string;
  readonly graphId?: string | null;
  readonly graphUpdatedAt?: string | null;
  readonly input: unknown;
  readonly graph: ScenarioGraph;
  readonly replaySequence: readonly ScenarioGraphReplayStep[];
  readonly currentNodeId: string;
  readonly availableTransitionIds?: readonly string[];
  readonly status: string;
  readonly latestRunId: string | null;
  readonly latestRunStatus: string | null;
  readonly diagnostics: readonly unknown[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** Reusable, backend-validated graph definition stored independently from run profiles. */
export interface ScenarioGraphDefinition {
  readonly graphId: string;
  readonly name: string;
  readonly registrationId: string;
  readonly scenarioId: string;
  readonly graph: ScenarioGraph;
  readonly updatedAt: string;
}
