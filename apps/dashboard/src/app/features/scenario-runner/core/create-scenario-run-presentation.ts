type EvidenceRecord = Record<string, unknown>;

export interface ScenarioRunPresentationStep {
  readonly key: string;
  readonly id: string | null;
  readonly kind: string | null;
  readonly label: string | null;
  readonly sourceIndex: number;
  readonly timestamp: string | null;
  readonly sourceEvidence: unknown;
}

export interface ScenarioRunPresentationAssertion {
  readonly key: string;
  readonly sourceIndex: number;
  readonly label: string | null;
  readonly passed: boolean | null;
  readonly expected: unknown;
  readonly actual: unknown;
  readonly sourceEvidence: unknown;
}

export interface ScenarioRunPresentation {
  readonly rawPayload: unknown;
  readonly rawJson: string;
  readonly identity: {
    readonly runId: string | null;
    readonly scenarioId: string | null;
    readonly executionMode: string | null;
  };
  readonly steps: readonly ScenarioRunPresentationStep[];
  readonly assertions: readonly ScenarioRunPresentationAssertion[];
  readonly assertionSummary: {
    readonly passed: number;
    readonly failed: number;
    readonly total: number;
  } | null;
}

function asRecord(value: unknown): EvidenceRecord | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  return value as EvidenceRecord;
}

function asArray(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : [];
}

function readString(record: EvidenceRecord | null, key: string): string | null {
  const value = record?.[key];
  return typeof value === 'string' ? value : null;
}

function readBoolean(record: EvidenceRecord | null, key: string): boolean | null {
  const value = record?.[key];
  return typeof value === 'boolean' ? value : null;
}

function serializeSource(rawPayload: unknown): string {
  if (typeof rawPayload === 'string') {
    return rawPayload;
  }
  try {
    return JSON.stringify(rawPayload, null, 2) ?? 'null';
  } catch {
    return '[Source payload could not be serialized.]';
  }
}

function resolveRunRecord(root: EvidenceRecord | null): EvidenceRecord | null {
  return asRecord(root?.['run']) ?? root;
}

function resolveRunOutput(run: EvidenceRecord | null): EvidenceRecord | null {
  return asRecord(run?.['output']);
}

function resolveSourceArray({
  root,
  run,
  output,
  keys,
}: {
  readonly root: EvidenceRecord | null;
  readonly run: EvidenceRecord | null;
  readonly output: EvidenceRecord | null;
  readonly keys: readonly string[];
}): readonly unknown[] | null {
  for (const record of [root, run, output]) {
    for (const key of keys) {
      const value = record?.[key];
      if (Array.isArray(value)) {
        return value;
      }
    }
  }
  return null;
}

function readSteps(source: readonly unknown[] | null): readonly ScenarioRunPresentationStep[] {
  return asArray(source).map((value, index) => {
    const record = asRecord(value);
    const id = readString(record, 'id');
    return {
      key: id ?? `trace-${index}`,
      id,
      kind: readString(record, 'kind'),
      label: readString(record, 'label'),
      sourceIndex: index,
      timestamp: readString(record, 'timestamp') ?? readString(record, 'at'),
      sourceEvidence: value,
    };
  });
}

function readAssertions(source: readonly unknown[] | null): readonly ScenarioRunPresentationAssertion[] {
  return asArray(source).map((value, index) => {
    const record = asRecord(value);
    const id = readString(record, 'id') ?? readString(record, 'key');
    return {
      key: id ?? `assertion-${index}`,
      sourceIndex: index,
      label: readString(record, 'name') ?? readString(record, 'label') ?? id,
      passed: readBoolean(record, 'passed'),
      expected: record?.['expected'],
      actual: record?.['actual'],
      sourceEvidence: value,
    };
  });
}

export function createScenarioRunPresentation(rawPayload: unknown): ScenarioRunPresentation {
  const root = asRecord(rawPayload);
  const run = resolveRunRecord(root);
  const output = resolveRunOutput(run);
  const traceSource = resolveSourceArray({
    root,
    run,
    output,
    keys: ['trace', 'steps'],
  });
  const assertionSource = resolveSourceArray({
    root,
    run,
    output,
    keys: ['assertionResults', 'assertions'],
  });
  const assertions = readAssertions(assertionSource);
  const knownResults = assertions.filter((item) => item.passed !== null);
  const assertionSummary = assertionSource === null
    ? null
    : {
      passed: knownResults.filter((item) => item.passed === true).length,
      failed: knownResults.filter((item) => item.passed === false).length,
      total: assertions.length,
    };

  return Object.freeze({
    rawPayload,
    rawJson: serializeSource(rawPayload),
    identity: Object.freeze({
      runId: readString(run, 'runId'),
      scenarioId: readString(run, 'scenarioId'),
      executionMode: readString(root, 'executionMode') ?? readString(run, 'executionMode') ?? readString(output, 'executionMode'),
    }),
    steps: Object.freeze(readSteps(traceSource)),
    assertions: Object.freeze(assertions),
    assertionSummary: assertionSummary ? Object.freeze(assertionSummary) : null,
  });
}
