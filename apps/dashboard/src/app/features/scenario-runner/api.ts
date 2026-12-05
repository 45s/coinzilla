import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import type {
  ScenarioCatalogEntry,
  ScenarioRunnerGateway,
} from './application';
import type { ScenarioRunRecord } from './core/run-contract';
import type { ScenarioGraphExecution } from './core/graph-workspace';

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

@Injectable({ providedIn: 'root' })
export class ScenarioRunnerApi implements ScenarioRunnerGateway {
  private readonly http = inject(HttpClient);
  private readonly base = 'http://127.0.0.1:4201/api/v1/scenario-runner';
  private readonly wsUrl = 'ws://127.0.0.1:4201/api/v1/trading/events';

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

  createEventSocket(): WebSocket {
    return new WebSocket(this.wsUrl);
  }
}
