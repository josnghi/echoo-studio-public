import { createHash } from 'node:crypto';
import type { ZodIssue } from 'zod';
import { kocWorkflowSchema, type KocWorkflow } from '../../contracts/src/index';

export type WorkflowValidationError = {
  code: string;
  path: string;
  message: string;
};

export type ExecutionPlan = {
  contractVersion: 1;
  workflowId: string;
  orderedNodeIds: string[];
  inputHash: string;
  snapshot: KocWorkflow;
};

export type WorkflowValidationResult =
  { valid: true; plan: ExecutionPlan } | { valid: false; errors: WorkflowValidationError[] };

function stable(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  return `{${Object.entries(value as Record<string, unknown>)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, item]) => `${JSON.stringify(key)}:${stable(item)}`)
    .join(',')}}`;
}

function issueToError(issue: ZodIssue): WorkflowValidationError {
  return { code: 'SCHEMA_INVALID', path: issue.path.join('.'), message: issue.message };
}

function validateGraph(workflow: KocWorkflow): WorkflowValidationError[] {
  const errors: WorkflowValidationError[] = [];
  const nodes = new Map(workflow.graph.nodes.map((node) => [node.id, node]));
  if (nodes.size !== workflow.graph.nodes.length) {
    errors.push({
      code: 'DUPLICATE_NODE',
      path: 'graph.nodes',
      message: 'Node IDs must be unique',
    });
  }
  const adjacency = new Map<string, string[]>();
  const incoming = new Map<string, number>();
  for (const id of nodes.keys()) {
    adjacency.set(id, []);
    incoming.set(id, 0);
  }
  for (const edge of workflow.graph.edges) {
    const from = nodes.get(edge.fromNode);
    const to = nodes.get(edge.toNode);
    if (!from || !to) {
      errors.push({
        code: 'UNKNOWN_NODE',
        path: `graph.edges.${edge.id}`,
        message: 'Edge references an unknown node',
      });
      continue;
    }
    const outputType = from.outputs[edge.fromPort];
    const inputType = to.inputs[edge.toPort];
    if (!outputType || !inputType) {
      errors.push({
        code: 'UNKNOWN_PORT',
        path: `graph.edges.${edge.id}`,
        message: 'Edge references an unknown port',
      });
      continue;
    }
    if (outputType !== inputType) {
      errors.push({
        code: 'PORT_TYPE_MISMATCH',
        path: `graph.edges.${edge.id}`,
        message: `${outputType} cannot connect to ${inputType}`,
      });
    }
    adjacency.get(from.id)?.push(to.id);
    incoming.set(to.id, (incoming.get(to.id) ?? 0) + 1);
  }
  const queue = [...incoming.entries()]
    .filter(([, count]) => count === 0)
    .map(([id]) => id)
    .sort();
  const visited: string[] = [];
  while (queue.length > 0) {
    const id = queue.shift();
    if (!id) break;
    visited.push(id);
    for (const next of [...(adjacency.get(id) ?? [])].sort()) {
      const count = (incoming.get(next) ?? 1) - 1;
      incoming.set(next, count);
      if (count === 0) queue.push(next);
    }
    queue.sort();
  }
  if (visited.length !== nodes.size) {
    errors.push({ code: 'GRAPH_CYCLE', path: 'graph', message: 'Workflow graph must be acyclic' });
  }
  return errors;
}

export function validateWorkflow(input: unknown): WorkflowValidationResult {
  const parsed = kocWorkflowSchema.safeParse(input);
  if (!parsed.success) return { valid: false, errors: parsed.error.issues.map(issueToError) };
  const sceneOrders = new Set(parsed.data.scenes.map((scene) => scene.order));
  const semanticErrors: WorkflowValidationError[] = [];
  if (sceneOrders.size !== parsed.data.scenes.length) {
    semanticErrors.push({
      code: 'DUPLICATE_SCENE_ORDER',
      path: 'scenes',
      message: 'Scene order values must be unique',
    });
  } else {
    const sortedOrders = [...sceneOrders].sort((left, right) => left - right);
    if (sortedOrders.some((order, index) => order !== index + 1)) {
      semanticErrors.push({
        code: 'SCENE_ORDER_GAP',
        path: 'scenes',
        message: 'Scene order values must be contiguous from 1 through N',
      });
    }
  }
  const normalized: KocWorkflow = {
    ...parsed.data,
    scenes: [...parsed.data.scenes].sort((left, right) => left.order - right.order),
  };
  semanticErrors.push(...validateGraph(normalized));
  if (parsed.data.fakeScenario === 'validation_failure') {
    semanticErrors.push({
      code: 'FAKE_VALIDATION_FAILURE',
      path: 'fakeScenario',
      message: 'Deterministic validation failure requested',
    });
  }
  if (semanticErrors.length > 0) return { valid: false, errors: semanticErrors };
  const orderedNodeIds = topologicalOrder(normalized);
  const inputHash = createHash('sha256').update(stable(normalized), 'utf8').digest('hex');
  return {
    valid: true,
    plan: {
      contractVersion: 1,
      workflowId: parsed.data.workflowId,
      orderedNodeIds,
      inputHash,
      snapshot: normalized,
    },
  };
}

function topologicalOrder(workflow: KocWorkflow): string[] {
  const incoming = new Map(workflow.graph.nodes.map((node) => [node.id, 0]));
  const adjacency = new Map(workflow.graph.nodes.map((node) => [node.id, [] as string[]]));
  for (const edge of workflow.graph.edges) {
    adjacency.get(edge.fromNode)?.push(edge.toNode);
    incoming.set(edge.toNode, (incoming.get(edge.toNode) ?? 0) + 1);
  }
  const queue = [...incoming.entries()]
    .filter(([, count]) => count === 0)
    .map(([id]) => id)
    .sort();
  const ordered: string[] = [];
  while (queue.length > 0) {
    const id = queue.shift();
    if (!id) break;
    ordered.push(id);
    for (const next of [...(adjacency.get(id) ?? [])].sort()) {
      const count = (incoming.get(next) ?? 1) - 1;
      incoming.set(next, count);
      if (count === 0) queue.push(next);
    }
    queue.sort();
  }
  return ordered;
}

export function canonicalJson(value: unknown): string {
  return stable(value);
}
