import { HttpClient } from '@angular/common/http';
import { InjectionToken, Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import type {
  ScenarioCatalogEntry,
  ScenarioRunnerGateway,
} from './application';
import type { ScenarioRunRecord } from './core/run-contract';
import type { ScenarioGraphExecution } from './core/graph-workspace';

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
  readonly strategyKey: string;
  readonly strategyName: string;
  readonly scenarios: readonly Omit<ScenarioCatalogEntry, 'catalogKey' | 'registrationId' | 'strategyKey' | 'strategyName'>[];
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
      strategyKey: registration.strategyKey,
      strategyName: registration.strategyName,
      catalogKey: createCatalogKey(registration.strategyId, scenario.id),
    })));
  }

  async submit(_input: {
    readonly registrationId: string;
    readonly scenarioId: string;
    readonly input: unknown;
    readonly execution?: ScenarioGraphExecution;
  }): Promise<ScenarioRunRecord> {
    throw new Error('DSR is read-only; HSR owns scenario execution.');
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

  async cancel(runId: string): Promise<unknown> {
    throw new Error(`DSR is read-only; run cancellation is not available for ${runId}.`);
  }

  async replay(runId: string): Promise<ScenarioRunRecord> {
    throw new Error(`DSR is read-only; exact-run replay is not available for ${runId}.`);
  }

  createEventSocket(): WebSocket {
    return new WebSocket(this.wsUrl);
  }
}
