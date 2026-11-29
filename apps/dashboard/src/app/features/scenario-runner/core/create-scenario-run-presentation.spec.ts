import { describe, expect, it } from 'vitest';
import { createScenarioRunPresentation } from './create-scenario-run-presentation';

describe('createScenarioRunPresentation', () => {
  it('projects only generic trace and assertion DTO fields while preserving the complete payload', () => {
    const payload = {
      runId: 'run-1',
      registrationId: 'opaque-registration',
      scenarioId: 'scenario-1',
      status: 'Completed',
      executionMode: 'simulation-only',
      input: { arbitraryInput: ['a', 'b'] },
      output: {
        trace: [{ id: 'step-1', kind: 'backend-event', label: 'Backend supplied label', timestamp: '2026-11-29T00:00:00Z', custom: { value: 1 } }],
        assertions: [{ id: 'assertion-1', name: 'Backend assertion', passed: true, expected: { value: 1 }, actual: { value: 1 }, customField: 'preserved' }],
        backendSpecificResult: { nested: true },
      },
      diagnostics: ['Backend diagnostic'],
      unknownFutureField: { accepted: true },
    };

    const presentation = createScenarioRunPresentation(payload);

    expect(presentation.rawPayload).toBe(payload);
    expect(JSON.parse(presentation.rawJson)).toEqual(payload);
    expect(presentation.identity).toEqual({ runId: 'run-1', scenarioId: 'scenario-1', executionMode: 'simulation-only' });
    expect(presentation.steps).toEqual([expect.objectContaining({
      key: 'step-1',
      id: 'step-1',
      kind: 'backend-event',
      label: 'Backend supplied label',
      sourceEvidence: payload.output.trace[0],
    })]);
    expect(presentation.assertions).toEqual([expect.objectContaining({
      key: 'assertion-1',
      label: 'Backend assertion',
      passed: true,
      expected: { value: 1 },
      actual: { value: 1 },
      sourceEvidence: payload.output.assertions[0],
    })]);
    expect(presentation.assertionSummary).toEqual({ passed: 1, failed: 0, total: 1 });
    expect(presentation.rawJson).toContain('unknownFutureField');
    expect(presentation.rawJson).toContain('backendSpecificResult');
  });

  it('does not infer trace steps or assertion outcomes when the DTO omits them', () => {
    const presentation = createScenarioRunPresentation({ runId: 'run-2', scenarioId: 'scenario-2', output: null });

    expect(presentation.steps).toEqual([]);
    expect(presentation.assertions).toEqual([]);
    expect(presentation.assertionSummary).toBeNull();
  });
});
