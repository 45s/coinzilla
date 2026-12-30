export type ScenarioRunStatus =
  | 'Accepted' | 'Queued' | 'Starting' | 'Running' | 'Cancelling'
  | 'Completed' | 'Failed' | 'Cancelled' | 'Timed out' | 'Blocked';

export interface ScenarioRunRecord {
  readonly runId: string;
  /** Opaque backend routing token; never interpreted or presented as a strategy. */
  readonly registrationId: string;
  readonly scenarioId: string;
  readonly executionMode?: string | null;
  readonly sourceRevision?: string | null;
  readonly replayOfRunId?: string | null;
  readonly status: ScenarioRunStatus;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly startedAt: string | null;
  readonly completedAt: string | null;
  readonly input: unknown;
  readonly execution?: unknown;
  readonly output: unknown;
  readonly diagnostics: readonly string[];
  readonly transitions: readonly { readonly status: ScenarioRunStatus; readonly at: string }[];
}

export interface ScenarioTraceStep {
  readonly id: string;
  readonly kind: string;
  readonly label: string;
  readonly eventId?: string;
  readonly inputs?: unknown;
  readonly outputs?: unknown;
  readonly decision?: unknown;
  readonly reason?: string;
  readonly source?: string;
}
