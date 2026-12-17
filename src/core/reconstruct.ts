import { err, ok, type Result, type Span, type SpanNode, type TraceGraph } from './types';

// Internal lookup helper. buildTraceGraph guarantees every id it stores is
// present, so this throw is unreachable for graphs produced by this module.
export function nodeOf(graph: TraceGraph, spanId: string): SpanNode {
  const node = graph.nodes[spanId];
  if (node === undefined) {
    throw new Error(`internal invariant: node ${spanId} missing from graph`);
  }
  return node;
}

// Span ids ordered so that every child appears before its parent. Depth order
// is a valid topological order of the tree (cycles are rejected at build).
export function byDepthDesc(graph: TraceGraph): string[] {
  return [...graph.order].sort((a, b) => nodeOf(graph, b).depth - nodeOf(graph, a).depth);
}

// Walk parent links upward, memoizing chains already proven cycle-free. The
// returned array lists the ids on the cycle, starting at the repeated id.
function findParentCycle(sorted: Span[], nodes: Record<string, SpanNode>): string[] | null {
  const resolved = new Set<string>();
  for (const span of sorted) {
    const path: string[] = [];
    const onPath = new Set<string>();
    let current: string | null = span.spanId;
    while (current !== null) {
      if (resolved.has(current)) {
        break;
      }
      if (onPath.has(current)) {
        return path.slice(path.indexOf(current));
      }
      onPath.add(current);
      path.push(current);
      const node: SpanNode | undefined = nodes[current];
      if (node === undefined) {
        break;
      }
      current = node.span.parentSpanId;
    }
    for (const id of path) {
      resolved.add(id);
    }
  }
  return null;
}

export function buildTraceGraph(spans: Span[]): Result<TraceGraph> {
  // Hostile input guard: non-finite times would corrupt every sort and every
  // duration downstream, so they are rejected before anything else.
  for (const span of spans) {
    if (!Number.isFinite(span.startTime)) {
      return err(`span ${span.spanId}: startTime must be a finite number`);
    }
    if (span.endTime !== null && !Number.isFinite(span.endTime)) {
      return err(`span ${span.spanId}: endTime must be null or a finite number`);
    }
  }

  const seen = new Set<string>();
  for (const span of spans) {
    if (seen.has(span.spanId)) {
      return err(`duplicate spanId ${span.spanId}`);
    }
    seen.add(span.spanId);
  }

  // Arrival order is irrelevant: the graph is keyed on start time, and a
  // stable sort keeps equal start times in arrival order (deterministic).
  const sorted = [...spans].sort((a, b) => a.startTime - b.startTime);

  const nodes: Record<string, SpanNode> = {};
  const order: string[] = [];
  for (const span of sorted) {
    nodes[span.spanId] = { span, spanId: span.spanId, children: [], depth: 0 };
    order.push(span.spanId);
  }

  const roots: string[] = [];
  const orphans: string[] = [];
  const openSpans: string[] = [];
  for (const span of sorted) {
    const parent = span.parentSpanId;
    if (parent === null) {
      roots.push(span.spanId);
    } else {
      const parentNode = nodes[parent];
      if (parentNode === undefined) {
        orphans.push(span.spanId);
      } else {
        parentNode.children.push(span.spanId);
      }
    }
    if (span.endTime === null) {
      openSpans.push(span.spanId);
    }
  }

  const cycle = findParentCycle(sorted, nodes);
  if (cycle !== null) {
    return err(`parent cycle detected: ${cycle.join(' -> ')} -> ${cycle[0]}`);
  }

  // Depths come from a breadth-first pass seeded with roots and orphans:
  // an orphan is the head of its own subtree and gets depth 0.
  const queue: string[] = [...roots, ...orphans];
  let maxDepth = 0;
  let head = 0;
  while (head < queue.length) {
    const id = queue[head];
    head += 1;
    if (id === undefined) {
      continue;
    }
    const node = nodes[id];
    if (node === undefined) {
      continue;
    }
    for (const childId of node.children) {
      const child = nodes[childId];
      if (child !== undefined) {
        child.depth = node.depth + 1;
        if (child.depth > maxDepth) {
          maxDepth = child.depth;
        }
        queue.push(childId);
      }
    }
  }

  return ok({ nodes, order, roots, orphans, openSpans, depth: maxDepth });
}
