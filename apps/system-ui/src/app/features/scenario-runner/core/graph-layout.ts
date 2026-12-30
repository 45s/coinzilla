import type { ScenarioGraph, ScenarioGraphSessionView, ScenarioGraphNode, ScenarioGraphTransition } from './graph-workspace';

const NODE_WIDTH = 180;
const NODE_HEIGHT = 82;
const HORIZONTAL_GAP = 110;
const VERTICAL_GAP = 54;
const PADDING = 40;
const MIN_CANVAS_WIDTH = 640;
const MIN_CANVAS_HEIGHT = 200;

export interface ScenarioGraphLayoutNode {
  readonly node: ScenarioGraphNode;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly depth: number;
  readonly current: boolean;
}

export interface ScenarioGraphLayoutTransition {
  readonly transition: ScenarioGraphTransition;
  readonly path: string;
  readonly labelX: number;
  readonly labelY: number;
  readonly status: 'COMPLETED' | 'AVAILABLE' | 'UNAVAILABLE' | 'UNKNOWN';
}

export interface ScenarioGraphLayout {
  readonly width: number;
  readonly height: number;
  readonly nodes: readonly ScenarioGraphLayoutNode[];
  readonly transitions: readonly ScenarioGraphLayoutTransition[];
}

function resolveNodeDepths(graph: ScenarioGraph): ReadonlyMap<string, number> {
  const nodeIds = new Set(graph.nodes.map((node) => node.id));
  const depths = new Map<string, number>();
  const outgoing = new Map<string, string[]>();
  for (const transition of graph.transitions) {
    if (!nodeIds.has(transition.from) || !nodeIds.has(transition.to)) {
      continue;
    }
    const targets = outgoing.get(transition.from) ?? [];
    targets.push(transition.to);
    outgoing.set(transition.from, targets);
  }
  const queue: string[] = [];
  if (nodeIds.has(graph.startNodeId)) {
    depths.set(graph.startNodeId, 0);
    queue.push(graph.startNodeId);
  }
  for (let cursor = 0; cursor < queue.length; cursor += 1) {
    const nodeId = queue[cursor];
    const nextDepth = (depths.get(nodeId) ?? 0) + 1;
    for (const targetId of outgoing.get(nodeId) ?? []) {
      if (depths.has(targetId)) {
        continue;
      }
      depths.set(targetId, nextDepth);
      queue.push(targetId);
    }
  }
  let maximumReachableDepth = 0;
  for (const depth of depths.values()) {
    maximumReachableDepth = Math.max(maximumReachableDepth, depth);
  }
  for (const node of graph.nodes) {
    if (!depths.has(node.id)) {
      depths.set(node.id, maximumReachableDepth + 1);
    }
  }
  return depths;
}

function groupNodesByDepth(input: {
  readonly nodes: readonly ScenarioGraphNode[];
  readonly depths: ReadonlyMap<string, number>;
}): ReadonlyMap<number, readonly ScenarioGraphNode[]> {
  const groups = new Map<number, ScenarioGraphNode[]>();
  for (const node of input.nodes) {
    const depth = input.depths.get(node.id) ?? 0;
    const group = groups.get(depth) ?? [];
    group.push(node);
    groups.set(depth, group);
  }
  return groups;
}

function createNodePositions(input: {
  readonly graph: ScenarioGraph;
  readonly depths: ReadonlyMap<string, number>;
  readonly groups: ReadonlyMap<number, readonly ScenarioGraphNode[]>;
  readonly currentNodeId?: string;
}): readonly ScenarioGraphLayoutNode[] {
  const rowByNodeId = new Map<string, number>();
  for (const group of input.groups.values()) {
    group.forEach((node, row) => rowByNodeId.set(node.id, row));
  }
  return input.graph.nodes.map((node) => {
    const depth = input.depths.get(node.id) ?? 0;
    const row = rowByNodeId.get(node.id) ?? 0;
    return Object.freeze({
      node,
      x: PADDING + depth * (NODE_WIDTH + HORIZONTAL_GAP),
      y: PADDING + row * (NODE_HEIGHT + VERTICAL_GAP),
      width: NODE_WIDTH,
      height: NODE_HEIGHT,
      depth,
      current: input.currentNodeId === node.id,
    });
  });
}

function createForwardEdge(input: {
  readonly transition: ScenarioGraphTransition;
  readonly source: ScenarioGraphLayoutNode;
  readonly target: ScenarioGraphLayoutNode;
  readonly status: ScenarioGraphLayoutTransition['status'];
}): ScenarioGraphLayoutTransition {
  const startX = input.source.x + input.source.width;
  const startY = input.source.y + input.source.height / 2;
  const endX = input.target.x;
  const endY = input.target.y + input.target.height / 2;
  const middleX = (startX + endX) / 2;
  return Object.freeze({
    transition: input.transition,
    path: `M ${startX} ${startY} C ${middleX} ${startY}, ${middleX} ${endY}, ${endX} ${endY}`,
    labelX: middleX,
    labelY: (startY + endY) / 2 - 10,
    status: input.status,
  });
}

function createBackwardEdge(input: {
  readonly transition: ScenarioGraphTransition;
  readonly source: ScenarioGraphLayoutNode;
  readonly target: ScenarioGraphLayoutNode;
  readonly status: ScenarioGraphLayoutTransition['status'];
  readonly lane: number;
}): ScenarioGraphLayoutTransition {
  const startX = input.source.x + input.source.width;
  const startY = input.source.y + input.source.height / 2;
  const endX = input.target.x + input.target.width;
  const endY = input.target.y + input.target.height / 2;
  const offset = 44 + input.lane * 18;
  const controlX = Math.max(startX, endX) + offset;
  return Object.freeze({
    transition: input.transition,
    path: `M ${startX} ${startY} C ${controlX} ${startY - offset}, ${controlX} ${endY - offset}, ${endX} ${endY}`,
    labelX: controlX,
    labelY: Math.min(startY, endY) - offset - 8,
    status: input.status,
  });
}

function resolveTransitionStatus(input: {
  readonly transition: ScenarioGraphTransition;
  readonly hasSessionView: boolean;
  readonly completedTransitionIds: ReadonlySet<string>;
  readonly availableTransitionIds: ReadonlySet<string>;
}): ScenarioGraphLayoutTransition['status'] {
  if (!input.hasSessionView) {
    return 'UNKNOWN';
  }
  if (input.completedTransitionIds.has(input.transition.id)) {
    return 'COMPLETED';
  }
  if (input.availableTransitionIds.has(input.transition.id)) {
    return 'AVAILABLE';
  }
  return 'UNAVAILABLE';
}

/** Position only the backend-published graph; session state is used solely to style its published path. */
export function createScenarioGraphLayout(input: {
  readonly graph: ScenarioGraph;
  readonly sessionView?: ScenarioGraphSessionView;
}): ScenarioGraphLayout {
  const { graph, sessionView } = input;
  const completedTransitionIds = new Set(sessionView?.completedSteps.map((step) => step.transitionId) ?? []);
  const availableTransitionIds = new Set(sessionView?.availableTransitions.map((transition) => transition.id) ?? []);
  const depths = resolveNodeDepths(graph);
  const groups = groupNodesByDepth({ nodes: graph.nodes, depths });
  const nodes = createNodePositions({
    graph,
    depths,
    groups,
    currentNodeId: sessionView?.currentNodeId,
  });
  const positions = new Map(nodes.map((node) => [node.node.id, node]));
  let backwardLane = 0;
  let hasBackwardTransitions = false;
  const transitions = graph.transitions.flatMap((transition) => {
    const source = positions.get(transition.from);
    const target = positions.get(transition.to);
    if (!source || !target) {
      return [];
    }
    const status = resolveTransitionStatus({
      transition,
      hasSessionView: sessionView !== undefined,
      completedTransitionIds,
      availableTransitionIds,
    });
    if (target.depth > source.depth) {
      return [createForwardEdge({ transition, source, target, status })];
    }
    const lane = backwardLane % 4;
    backwardLane += 1;
    hasBackwardTransitions = true;
    return [createBackwardEdge({ transition, source, target, status, lane })];
  });
  let maximumDepth = 0;
  let maximumRows = 1;
  for (const depth of depths.values()) {
    maximumDepth = Math.max(maximumDepth, depth);
  }
  for (const group of groups.values()) {
    maximumRows = Math.max(maximumRows, group.length);
  }
  const width = Math.max(
    MIN_CANVAS_WIDTH,
    PADDING * 2 + (maximumDepth + 1) * NODE_WIDTH + maximumDepth * HORIZONTAL_GAP + (hasBackwardTransitions ? 120 : 0),
  );
  const height = Math.max(
    MIN_CANVAS_HEIGHT,
    PADDING * 2 + maximumRows * NODE_HEIGHT + (maximumRows - 1) * VERTICAL_GAP,
  );
  return Object.freeze({
    width,
    height,
    nodes: Object.freeze(nodes),
    transitions: Object.freeze(transitions),
  });
}
