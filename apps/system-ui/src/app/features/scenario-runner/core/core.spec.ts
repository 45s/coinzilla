import { describe, expect, it } from 'vitest';
import { createAiDebugPackage } from './create-ai-debug-package';
import type { ScenarioRunRecord } from './run-contract';

const run: ScenarioRunRecord = {
  runId: 'run-1',
  registrationId: 'opaque-registration',
  scenarioId: 'example-scenario',
  status: 'Completed',
  createdAt: '2026-11-25T00:00:00Z',
  updatedAt: '2026-11-25T00:00:01Z',
  startedAt: '2026-11-25T00:00:00Z',
  completedAt: '2026-11-25T00:00:01Z',
  input: { secret: 'hidden' },
  output: { result: 'recorded' },
  diagnostics: [],
  transitions: [{ status: 'Completed', at: '2026-11-25T00:00:01Z' }],
};

describe('Scenario Runner generic core', () => {
  it('produces a versioned debug package and redacts secret-like keys recursively', () => {
    const scenario = {
      id: 'example-scenario',
      name: 'Backend supplied scenario',
      defaultInput: { value: 'source data' },
    };
    const report = JSON.parse(createAiDebugPackage({
      run,
      trace: [{ id: 'step-1', kind: 'event', label: 'Backend event', outputs: { apiKey: 'secret', value: 1 } }],
      scenario,
    }));
    expect(report.schemaVersion).toBe(2);
    expect(report.run.input.secret).toBe('[REDACTED]');
    expect(report.trace[0].outputs.apiKey).toBe('[REDACTED]');
    expect(report.scenarioCatalogSnapshot).toEqual(scenario);
    expect(report.scenarioCatalogSnapshotProvenance).toBe('current-catalog-at-export-time-not-verified-as-run-time');
    expect(report.execution).toEqual({
      mode: 'simulation-only',
      outcome: 'result-recorded',
      workerIsolation: 'unverified',
    });
    expect(report.traceCompleteness).toBe('completeness-unverified');
  });

  it('redacts private keys, cookies, session identifiers and signatures recursively', () => {
    const sensitiveEvidence = {
      privateKey: 'private-key-value',
      sessionCookie: 'session-cookie-value',
      nested: { signature: 'signature-value', accessToken: 'access-token-value' },
    };
    const report = JSON.parse(createAiDebugPackage({
      run: { ...run, output: sensitiveEvidence },
      trace: [{
        id: 'sensitive-step',
        kind: 'event',
        label: 'Sensitive evidence',
        outputs: sensitiveEvidence,
      }],
      metadata: { sessionId: 'session-id-value' },
    }));

    expect(report.run.output).toEqual({
      privateKey: '[REDACTED]',
      sessionCookie: '[REDACTED]',
      nested: { signature: '[REDACTED]', accessToken: '[REDACTED]' },
    });
    expect(report.trace[0].outputs.nested.accessToken).toBe('[REDACTED]');
    expect(report.metadata.sessionId).toBe('[REDACTED]');
    expect(sensitiveEvidence.privateKey).toBe('private-key-value');
    expect(sensitiveEvidence.nested.signature).toBe('signature-value');
  });

  it('labels blocked runs as not executed and preserves unavailable worker-isolation evidence', () => {
    const blockedRun: ScenarioRunRecord = {
      ...run,
      status: 'Blocked',
      startedAt: null,
      completedAt: null,
      output: null,
    };
    const report = JSON.parse(createAiDebugPackage({ run: blockedRun, trace: [] }));
    expect(report.execution).toEqual({
      mode: 'simulation-only',
      outcome: 'not-executed',
      workerIsolation: 'unverified',
    });
  });

  it('requires a run record and an ordered trace', () => {
    expect(() => createAiDebugPackage({ run: null as never, trace: [] })).toThrow(/required/);
  });

  it('redacts credential material embedded in diagnostics and nested arrays', () => {
    const evidence = [
      'Authorization: Bearer bearer-secret-123',
      'api_key=api-key-secret-456',
      'Cookie: session=browser-session-secret; refresh_token=refresh-secret',
      '-----BEGIN ENCRYPTED PRIVATE KEY-----\\nprivate-key-secret\\n-----END ENCRYPTED PRIVATE KEY-----',
    ];
    const report = JSON.parse(createAiDebugPackage({
      run: { ...run, diagnostics: evidence },
      trace: [{
        id: 'credential-evidence',
        kind: 'diagnostic',
        label: 'Credential-bearing diagnostics',
        outputs: { nested: [evidence] },
      }],
    }));
    const serialized = JSON.stringify(report);
    for (const secret of ['bearer-secret-123', 'api-key-secret-456', 'browser-session-secret', 'refresh-secret', 'private-key-secret']) {
      expect(serialized).not.toContain(secret);
    }
    expect(serialized).toContain('[REDACTED]');
  });
});
