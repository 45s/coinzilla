export type ScenarioGuideStepKind = 'start' | 'production-flow' | 'decision' | 'condition' | 'injected-failure' | 'outcome';
export interface ScenarioGuideStep { readonly id: string; readonly kind: ScenarioGuideStepKind; readonly label: string; readonly detail: string; }
export interface ScenarioGuide { readonly title: string; readonly availability: 'EXECUTABLE' | 'PRELIMINARY' | 'INSPECTION_ONLY'; readonly purpose: string; readonly startingState: string; readonly injectedCondition: string; readonly expectedOutcome: string; readonly limitations: readonly string[]; readonly steps: readonly ScenarioGuideStep[]; }
function formatValue(value: unknown): string { if (value === undefined) return 'Not declared by the source catalogue.'; if (typeof value === 'string') return value; return JSON.stringify(value, null, 2); }
function eventName(event: unknown, index: number): string { if (typeof event === 'object' && event !== null && 'type' in event && typeof (event as { type?: unknown }).type === 'string') return (event as { type: string }).type; return `Input event ${index + 1}`; }
/** Projects backend-published metadata without strategy-specific assumptions. */
export function getScenarioGuide({ scenarioName, executable, details }: { readonly scenarioName: string; readonly executable: boolean; readonly details?: Readonly<Record<string, unknown>>; }): ScenarioGuide | null {
  if (!details) return null;
  const events = Array.isArray(details['inputEvents']) ? details['inputEvents'] : [];
  const expected = { state: details['expectedState'], orders: details['expectedOrders'], accounting: details['expectedAccounting'], sideEffects: details['expectedSideEffects'], invariants: details['invariants'] };
  const steps: ScenarioGuideStep[] = [
    { id: 'declared-initial-state', kind: 'start', label: 'Declared initial state', detail: formatValue(details['initialState']) },
    ...events.map((event, index) => ({ id: `declared-event-${index + 1}`, kind: 'condition' as const, label: `Input event ${index + 1}: ${eventName(event, index)}`, detail: formatValue(event) })),
    { id: 'declared-expected-outcomes', kind: 'outcome', label: 'Declared expected outcomes', detail: formatValue(expected) },
  ];
  return Object.freeze({
    title: typeof details['title'] === 'string' ? details['title'] : scenarioName,
    availability: executable ? 'EXECUTABLE' : 'INSPECTION_ONLY',
    purpose: typeof details['description'] === 'string' ? details['description'] : 'Scenario description supplied by the backend catalogue.',
    startingState: formatValue(details['initialState']),
    injectedCondition: formatValue({ preconditions: details['preconditions'], inputEvents: events }),
    expectedOutcome: formatValue(expected),
    limitations: Object.freeze(['This guide is a projection of backend-published metadata, not an execution trace.', executable ? 'Only the isolated Runner result and its recorded trace provide evidence of an executed run.' : 'This scenario is not executable in the current backend catalogue; declared events are not run evidence.', 'Mapped test references do not establish that the Dashboard Runner executed a scenario.']),
    steps: Object.freeze(steps),
  });
}
