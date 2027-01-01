function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function parseScenarioRunnerUpdateEvent(raw: unknown): string | null {
  if (typeof raw !== 'string') {
    return null;
  }

  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    return null;
  }

  if (!isRecord(payload) || payload['type'] !== 'scenario-runner.update' || !isRecord(payload['data'])) {
    return null;
  }

  const runId = payload['data']['runId'];
  if (typeof runId !== 'string') {
    return null;
  }

  const normalizedRunId = runId.trim();
  return normalizedRunId.length > 0 ? normalizedRunId : null;
}
