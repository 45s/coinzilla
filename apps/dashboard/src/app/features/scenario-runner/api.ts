import { HttpClient } from '@angular/common/http';
import { InjectionToken, Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import type {
  ScenarioCatalogEntry,
  ScenarioRunnerGateway,
} from './application';
import type { ScenarioRunRecord } from './core/run-contract';
import type { ScenarioGraphExecution, ScenarioGraphReplayStep } from './core/graph-workspace';
import type { ScenarioGraphDefinition, ScenarioGraphSession, ScenarioRunProfile } from './core/workspace-contract';

export const SCENARIO_RUNNER_API_BASE_URL = new InjectionToken<string>(
  'SCENARIO_RUNNER_API_BASE_URL',
  {
    providedIn: 'root',
    factory: () => 'http://127.0.0.1:4201/api/v1/scenario-runner',
  },
);

export const SCENARIO_RUNNER_EVENT_SOCKET_URL = new InjectionToken<string>(
  'SCENARIO_RUNNER_EVENT_SOCKET_URL',
  {
    providedIn: 'root',
    factory: () => 'ws://127.0.0.1:4201/api/v1/trading/events',
  },
);

interface ScenarioRunnerEnvelope<T> {
  readonly ok: true;
  readonly data: T;
}

interface ScenarioCatalogRegistrationDto {
  /** Existing API field retained as an opaque registration routing token. */
  readonly strategyId: string;
  readonly scenarios: readonly Omit<ScenarioCatalogEntry, 'catalogKey' | 'registrationId'>[];
}

type ScenarioRunTransportDto = Omit<ScenarioRunRecord, 'registrationId'> & {
  /** Existing API field retained only at the HTTP adapter boundary. */
  readonly strategyId: string;
};

function createCatalogKey(registrationId: string, scenarioId: string): string {
  return JSON.stringify([registrationId, scenarioId]);
}

function normalizeRun(record: ScenarioRunTransportDto): ScenarioRunRecord {
  const { strategyId, ...run } = record;
  return { ...run, registrationId: strategyId };
}

type ScenarioGraphTransportDto = Omit<ScenarioGraphDefinition, 'registrationId'> & {
  readonly strategyId: string;
};

type ScenarioProfileTransportDto = Omit<ScenarioRunProfile, 'registrationId'> & {
  readonly strategyId: string;
};

type ScenarioSessionTransportDto = Omit<ScenarioGraphSession, 'registrationId'> & {
  readonly strategyId: string;
};

function normalizeGraph(graph: ScenarioGraphTransportDto): ScenarioGraphDefinition {
  const { strategyId, ...value } = graph;
  return { ...value, registrationId: strategyId };
}

function normalizeProfile(profile: ScenarioProfileTransportDto): ScenarioRunProfile {
  const { strategyId, ...value } = profile;
  return { ...value, registrationId: strategyId };
}

function normalizeSession(session: ScenarioSessionTransportDto): ScenarioGraphSession {
  const { strategyId, ...value } = session;
  return { ...value, registrationId: strategyId };
}

@Injectable({ providedIn: 'root' })
export class ScenarioRunnerApi implements ScenarioRunnerGateway {
  private readonly http = inject(HttpClient);
  private readonly base = inject(SCENARIO_RUNNER_API_BASE_URL);
  private readonly wsUrl = inject(SCENARIO_RUNNER_EVENT_SOCKET_URL);

  async loadCatalog(): Promise<readonly ScenarioCatalogEntry[]> {
    const response = await firstValueFrom(
      this.http.get<ScenarioRunnerEnvelope<readonly ScenarioCatalogRegistrationDto[]>>(`${this.base}/catalog`),
    );
    return response.data.flatMap((registration) => registration.scenarios.map((scenario) => ({
      ...scenario,
      registrationId: registration.strategyId,
      catalogKey: createCatalogKey(registration.strategyId, scenario.id),
    })));
  }

  async submit(input: {
    readonly registrationId: string;
    readonly scenarioId: string;
    readonly input: unknown;
    readonly execution?: ScenarioGraphExecution;
  }): Promise<ScenarioRunRecord> {
    const { registrationId, ...request } = input;
    const response = await firstValueFrom(
      this.http.post<ScenarioRunnerEnvelope<ScenarioRunTransportDto>>(`${this.base}/runs`, {
        ...request,
        strategyId: registrationId,
      }),
    );
    return normalizeRun(response.data);
  }

  async loadHistory(): Promise<readonly ScenarioRunRecord[]> {
    const response = await firstValueFrom(
      this.http.get<ScenarioRunnerEnvelope<readonly ScenarioRunTransportDto[]>>(`${this.base}/runs`),
    );
    return response.data.map(normalizeRun);
  }

  async getRun(runId: string): Promise<ScenarioRunRecord> {
    const response = await firstValueFrom(
      this.http.get<ScenarioRunnerEnvelope<ScenarioRunTransportDto>>(`${this.base}/runs/${encodeURIComponent(runId)}`),
    );
    return normalizeRun(response.data);
  }

  async waitForRun({ runId, timeoutMs = 35_000, pollIntervalMs = 250 }: {
    readonly runId: string;
    readonly timeoutMs?: number;
    readonly pollIntervalMs?: number;
  }): Promise<ScenarioRunRecord> {
    if (!Number.isFinite(timeoutMs) || timeoutMs < 0 ||
        !Number.isFinite(pollIntervalMs) || pollIntervalMs < 0) {
      throw new RangeError('Scenario run polling bounds must be non-negative finite numbers.');
    }
    const deadline = Date.now() + timeoutMs;
    while (true) {
      const run = await this.getRun(runId);
      if (['Completed', 'Failed', 'Cancelled', 'Timed out', 'Blocked'].includes(run.status)) {
        return run;
      }
      if (Date.now() >= deadline) {
        throw new Error(`Scenario run "${runId}" did not reach a terminal state before the polling deadline.`);
      }
      await new Promise<void>((resolve) => setTimeout(resolve, pollIntervalMs));
    }
  }

  async cancel(runId: string): Promise<unknown> {
    const response = await firstValueFrom(
      this.http.post<ScenarioRunnerEnvelope<unknown>>(`${this.base}/runs/${encodeURIComponent(runId)}/cancel`, {}),
    );
    return response.data;
  }

  async replay(runId: string): Promise<ScenarioRunRecord> {
    const response = await firstValueFrom(
      this.http.post<ScenarioRunnerEnvelope<ScenarioRunTransportDto>>(`${this.base}/runs/${encodeURIComponent(runId)}/replay`, {}),
    );
    return normalizeRun(response.data);
  }

  async listGraphs(): Promise<readonly ScenarioGraphDefinition[]> {
    const response = await firstValueFrom(
      this.http.get<ScenarioRunnerEnvelope<readonly ScenarioGraphTransportDto[]>>(`${this.base}/graphs`),
    );
    return response.data.map(normalizeGraph);
  }

  async getGraph(graphId: string): Promise<ScenarioGraphDefinition> {
    const response = await firstValueFrom(
      this.http.get<ScenarioRunnerEnvelope<ScenarioGraphTransportDto>>(`${this.base}/graphs/${encodeURIComponent(graphId)}`),
    );
    return normalizeGraph(response.data);
  }

  async saveGraph(input: {
    readonly graphId?: string;
    readonly name: string;
    readonly registrationId: string;
    readonly scenarioId: string;
    readonly graph: ScenarioGraphDefinition['graph'];
  }): Promise<ScenarioGraphDefinition> {
    const { registrationId, graphId, ...graph } = input;
    const url = graphId === undefined
      ? `${this.base}/graphs`
      : `${this.base}/graphs/${encodeURIComponent(graphId)}`;
    const response = await firstValueFrom(
      graphId === undefined
        ? this.http.post<ScenarioRunnerEnvelope<ScenarioGraphTransportDto>>(url, {
          ...graph,
          strategyId: registrationId,
        })
        : this.http.put<ScenarioRunnerEnvelope<ScenarioGraphTransportDto>>(url, {
          ...graph,
          strategyId: registrationId,
        }),
    );
    return normalizeGraph(response.data);
  }

  async deleteGraph(graphId: string): Promise<void> {
    await firstValueFrom(
      this.http.delete<ScenarioRunnerEnvelope<unknown>>(`${this.base}/graphs/${encodeURIComponent(graphId)}`),
    );
  }

  async listProfiles(): Promise<readonly ScenarioRunProfile[]> {
    const response = await firstValueFrom(
      this.http.get<ScenarioRunnerEnvelope<readonly ScenarioProfileTransportDto[]>>(`${this.base}/profiles`),
    );
    return response.data.map(normalizeProfile);
  }

  async saveProfile(input: {
    readonly profileId?: string;
    readonly name: string;
    readonly registrationId: string;
    readonly scenarioId: string;
    readonly graphId?: string | null;
    readonly input: unknown;
    readonly replaySequence: readonly ScenarioGraphReplayStep[];
  }): Promise<ScenarioRunProfile> {
    const { registrationId, ...profile } = input;
    const response = await firstValueFrom(
      this.http.post<ScenarioRunnerEnvelope<ScenarioProfileTransportDto>>(`${this.base}/profiles`, {
        ...profile,
        strategyId: registrationId,
      }),
    );
    return normalizeProfile(response.data);
  }

  async deleteProfile(profileId: string): Promise<void> {
    await firstValueFrom(
      this.http.delete<ScenarioRunnerEnvelope<unknown>>(`${this.base}/profiles/${encodeURIComponent(profileId)}`),
    );
  }

  async listSessions(): Promise<readonly ScenarioGraphSession[]> {
    const response = await firstValueFrom(
      this.http.get<ScenarioRunnerEnvelope<readonly ScenarioSessionTransportDto[]>>(`${this.base}/sessions`),
    );
    return response.data.map(normalizeSession);
  }

  async createSession(input: {
    readonly registrationId: string;
    readonly scenarioId: string;
    readonly graphId?: string | null;
    readonly input: unknown;
  }): Promise<ScenarioGraphSession> {
    const { registrationId, ...session } = input;
    const response = await firstValueFrom(
      this.http.post<ScenarioRunnerEnvelope<ScenarioSessionTransportDto>>(`${this.base}/sessions`, {
        ...session,
        strategyId: registrationId,
      }),
    );
    return normalizeSession(response.data);
  }

  async createSessionFromProfile(profileId: string): Promise<ScenarioGraphSession> {
    const response = await firstValueFrom(
      this.http.post<ScenarioRunnerEnvelope<ScenarioSessionTransportDto>>(`${this.base}/sessions/from-profile`, {
        profileId,
      }),
    );
    return normalizeSession(response.data);
  }

  async getSession(sessionId: string): Promise<ScenarioGraphSession> {
    const response = await firstValueFrom(
      this.http.get<ScenarioRunnerEnvelope<ScenarioSessionTransportDto>>(`${this.base}/sessions/${encodeURIComponent(sessionId)}`),
    );
    return normalizeSession(response.data);
  }

  async stepSession(input: {
    readonly sessionId: string;
    readonly transitionId: string;
    readonly event: Readonly<Record<string, unknown>>;
  }): Promise<ScenarioGraphSession> {
    const { sessionId, ...step } = input;
    const response = await firstValueFrom(
      this.http.post<ScenarioRunnerEnvelope<ScenarioSessionTransportDto>>(
        `${this.base}/sessions/${encodeURIComponent(sessionId)}/steps`,
        step,
      ),
    );
    return normalizeSession(response.data);
  }

  async resetSession(sessionId: string): Promise<ScenarioGraphSession> {
    const response = await firstValueFrom(
      this.http.post<ScenarioRunnerEnvelope<ScenarioSessionTransportDto>>(
        `${this.base}/sessions/${encodeURIComponent(sessionId)}/reset`,
        {},
      ),
    );
    return normalizeSession(response.data);
  }

  async deleteSession(sessionId: string): Promise<void> {
    await firstValueFrom(
      this.http.delete<ScenarioRunnerEnvelope<unknown>>(`${this.base}/sessions/${encodeURIComponent(sessionId)}`),
    );
  }

  async cancelSession(sessionId: string): Promise<ScenarioGraphSession> {
    const response = await firstValueFrom(
      this.http.post<ScenarioRunnerEnvelope<ScenarioSessionTransportDto>>(
        `${this.base}/sessions/${encodeURIComponent(sessionId)}/cancel`,
        {},
      ),
    );
    return normalizeSession(response.data);
  }

  createEventSocket(): WebSocket {
    return new WebSocket(this.wsUrl);
  }
}
