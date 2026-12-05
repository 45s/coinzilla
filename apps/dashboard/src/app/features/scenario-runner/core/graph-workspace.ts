export interface ScenarioGraphNode {
  readonly id: string;
  readonly kind: string;
  readonly label?: string;
  readonly [key: string]: unknown;
}

export interface ScenarioGraphTransition {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly eventType: string;
  readonly guard?: unknown;
  readonly [key: string]: unknown;
}

export interface ScenarioGraph {
  readonly startNodeId: string;
  readonly maxTransitions: number;
  readonly nodes: readonly ScenarioGraphNode[];
  readonly transitions: readonly ScenarioGraphTransition[];
}

export interface ScenarioGraphReplayStep {
  readonly transitionId: string;
  readonly event: Readonly<Record<string, unknown>>;
}

export interface ScenarioGraphExecution {
  readonly mode: 'graph';
  readonly graphId?: string | null;
  readonly graph?: ScenarioGraph;
  readonly replaySequence: readonly ScenarioGraphReplayStep[];
  readonly nextStep: ScenarioGraphReplayStep;
}

export interface ScenarioGraphSessionView {
  readonly currentNodeId: string;
  readonly currentNode: ScenarioGraphNode | undefined;
  readonly completedSteps: readonly ScenarioGraphReplayStep[];
  readonly availableTransitions: readonly ScenarioGraphTransition[];
  readonly unavailableTransitions: readonly ScenarioGraphTransition[];
  readonly status: string;
  readonly diagnostics: readonly unknown[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function readGraphHistory(output: unknown): readonly ScenarioGraphReplayStep[] {
  if (!isRecord(output) || !Array.isArray(output['history'])) {
    return [];
  }
  return output['history'].flatMap((entry): ScenarioGraphReplayStep[] => {
    if (!isRecord(entry) || typeof entry['transitionId'] !== 'string' || !isRecord(entry['event'])) {
      return [];
    }
    return [{ transitionId: entry['transitionId'], event: entry['event'] }];
  });
}

/** Build a presentation-neutral snapshot from the backend graph and its latest execution evidence. */
export function createScenarioGraphSessionView(input: {
  readonly graph: ScenarioGraph;
  readonly output?: unknown;
  readonly replaySequence?: readonly ScenarioGraphReplayStep[];
}): ScenarioGraphSessionView {
  const { graph, output } = input;
  const backendHistory = readGraphHistory(output);
  const completedSteps = backendHistory.length > 0 || (isRecord(output) && Array.isArray(output['history']))
    ? backendHistory
    : input.replaySequence ?? [];
  let replayedNodeId = graph.startNodeId;
  for (const step of completedSteps) {
    const transition = graph.transitions.find((item) => item.id === step.transitionId && item.from === replayedNodeId);
    if (!transition) {
      replayedNodeId = graph.startNodeId;
      break;
    }
    replayedNodeId = transition.to;
  }
  const currentNodeId = isRecord(output) && typeof output['currentNodeId'] === 'string'
    ? output['currentNodeId']
    : replayedNodeId;
  const currentNode = graph.nodes.find((node) => node.id === currentNodeId);
  const status = isRecord(output) && typeof output['status'] === 'string'
    ? output['status']
    : completedSteps.length > 0 ? 'PAUSED' : 'READY';
  const diagnostics = isRecord(output) && Array.isArray(output['diagnostics'])
    ? output['diagnostics']
    : [];
  const outgoingTransitions = graph.transitions.filter((transition) =>
    transition.from === currentNodeId);
  const persistedAvailableIds = isRecord(output) && Array.isArray(output['availableTransitionIds'])
    ? output['availableTransitionIds'].filter((id): id is string => typeof id === 'string')
    : outgoingTransitions
      .filter((transition) => transition.guard === undefined)
      .map((transition) => transition.id);
  const availableIds = new Set(persistedAvailableIds);
  const terminalStatus = status === 'RUNNING' || status === 'COMPLETED' || status === 'FAILED' ||
    status === 'BLOCKED' || status === 'CANCELLED' || status === 'LIMIT_REACHED' || status === 'STALE' || status === 'INTERRUPTED';
  const availableTransitions = terminalStatus
    ? []
    : outgoingTransitions.filter((transition) => availableIds.has(transition.id));
  const unavailableTransitions = terminalStatus
    ? []
    : outgoingTransitions.filter((transition) => !availableIds.has(transition.id));
  return Object.freeze({
    currentNodeId,
    currentNode,
    completedSteps: Object.freeze(completedSteps),
    availableTransitions: Object.freeze(availableTransitions),
    unavailableTransitions: Object.freeze(unavailableTransitions),
    status,
    diagnostics: Object.freeze(diagnostics),
  });
}

/** Create the next isolated HSR graph request; the backend replays the accepted prefix in a fresh worker. */
export function createScenarioGraphStepExecution(input: {
  readonly graphId?: string | null;
  readonly graph?: ScenarioGraph;
  readonly completedSteps: readonly ScenarioGraphReplayStep[];
  readonly transition: ScenarioGraphTransition;
  readonly eventJson: string;
}): ScenarioGraphExecution {
  const { graphId, graph, completedSteps, transition, eventJson } = input;
  let parsed: unknown;
  try {
    parsed = JSON.parse(eventJson);
  } catch {
    throw new TypeError('Graph event must be valid JSON.');
  }
  if (!isRecord(parsed)) {
    throw new TypeError('Graph event must be a JSON object.');
  }
  if (parsed['type'] !== undefined && parsed['type'] !== transition.eventType) {
    throw new TypeError(`Graph event type must be "${transition.eventType}".`);
  }
  const event = Object.freeze({ ...parsed, type: transition.eventType });
  const nextStep = Object.freeze({ transitionId: transition.id, event });
  return Object.freeze({
    mode: 'graph',
    ...(graphId === undefined ? {} : { graphId }),
    ...(graph === undefined ? {} : { graph }),
    replaySequence: Object.freeze(completedSteps.map((step) => Object.freeze({
      transitionId: step.transitionId,
      event: Object.freeze({ ...step.event }),
    }))),
    nextStep,
  });
}

/** Re-submit a saved graph path as one bounded run using the final step as the worker's selected step. */
export function createScenarioGraphReplayExecution(input: {
  readonly graphId?: string | null;
  readonly graph?: ScenarioGraph;
  readonly replaySequence: readonly ScenarioGraphReplayStep[];
}): ScenarioGraphExecution | undefined {
  const { graphId, graph, replaySequence } = input;
  if (replaySequence.length === 0) {
    return undefined;
  }
  const completedSteps = replaySequence.slice(0, -1);
  const nextStep = replaySequence[replaySequence.length - 1];
  return Object.freeze({
    mode: 'graph',
    replaySequence: Object.freeze(completedSteps.map((step) => Object.freeze({
      transitionId: step.transitionId,
      event: Object.freeze({ ...step.event }),
    }))),
    nextStep: Object.freeze({
      transitionId: nextStep.transitionId,
      event: Object.freeze({ ...nextStep.event }),
    }),
  });
}
