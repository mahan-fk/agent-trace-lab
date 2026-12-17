import { byDepthDesc, nodeOf } from './reconstruct';
import type { CriticalPath, DuplicatedWorkGroup, RetryReport, Span, TraceGraph } from './types';

// Open spans contribute zero duration: their cost is not final yet. Negative
// results (children outliving the parent) are clamped so hostile input cannot
// produce negative durations.
export function spanDuration(span: Span): number {
  if (span.endTime === null) {
    return 0;
  }
  return Math.max(0, span.endTime - span.startTime);
}

// Self time is wall-clock duration minus the time billed to direct children.
export function selfTime(graph: TraceGraph, spanId: string): number {
  const node = nodeOf(graph, spanId);
  let childTotal = 0;
  for (const childId of node.children) {
    childTotal += spanDuration(nodeOf(graph, childId).span);
  }
  return spanDuration(node.span) - childTotal;
}

// The critical path is the root-to-leaf path maximizing summed self time, so
// it answers "which chain of spans actually burned the wall clock". Orphan
// heads act as roots: their subtrees are real work even though the parent
// context is missing.
export function criticalPath(graph: TraceGraph): CriticalPath {
  if (graph.order.length === 0) {
    return { pathMs: 0, pathSpanIds: [] };
  }

  // best[id] = selfTime(id) + best of the best child path, computed children
  // first (depth-descending order is a valid bottom-up order for a tree).
  const best: Record<string, number> = {};
  for (const id of byDepthDesc(graph)) {
    const node = nodeOf(graph, id);
    let childBest: number | null = null;
    for (const childId of node.children) {
      const value = best[childId] ?? 0;
      if (childBest === null || value > childBest) {
        childBest = value;
      }
    }
    best[id] = selfTime(graph, id) + (childBest ?? 0);
  }

  const effectiveRoots = new Set<string>([...graph.roots, ...graph.orphans]);
  let start: string | null = null;
  for (const id of graph.order) {
    if (!effectiveRoots.has(id)) {
      continue;
    }
    if (start === null || (best[id] ?? 0) > (best[start] ?? 0)) {
      start = id;
    }
  }
  if (start === null) {
    return { pathMs: 0, pathSpanIds: [] };
  }

  // Walk down from the chosen start, always following the best child. Strict
  // comparison keeps the first (earliest-starting) child on ties.
  const path: string[] = [];
  let current: string = start;
  for (;;) {
    path.push(current);
    const node = nodeOf(graph, current);
    let next: string | null = null;
    let nextBest: number | null = null;
    for (const childId of node.children) {
      const value = best[childId] ?? 0;
      if (nextBest === null || value > nextBest) {
        nextBest = value;
        next = childId;
      }
    }
    if (next === null) {
      break;
    }
    current = next;
  }

  return { pathMs: best[start] ?? 0, pathSpanIds: path };
}

// A retry span signals itself structurally in one of three ways: the name
// mentions retry, an event is literally named retry, or the span carries a
// retry.attempt attribute. No other attribute keys are interpreted.
const RETRY_NAME = /retry/i;

export function isRetrySpan(span: Span): boolean {
  if (RETRY_NAME.test(span.name)) {
    return true;
  }
  for (const event of span.events) {
    if (event.name === 'retry') {
      return true;
    }
  }
  return span.attributes['retry.attempt'] !== undefined;
}

// A logical operation is a distinct (parentSpanId, name) group: the same key
// that identifies duplicated work. Amplification is retry spans per logical
// operation, so a value of 3 means three retries for every unit of work.
export function retryAmplification(graph: TraceGraph): RetryReport {
  const retrySpanIds: string[] = [];
  const ops = new Set<string>();
  for (const id of graph.order) {
    const span = nodeOf(graph, id).span;
    if (isRetrySpan(span)) {
      retrySpanIds.push(id);
    }
    ops.add(`${span.parentSpanId ?? '<root>'}::${span.name}`);
  }
  const logicalOps = ops.size;
  const amplification = logicalOps === 0 ? 0 : retrySpanIds.length / logicalOps;
  return { retrySpanIds, logicalOps, amplification };
}

// Duplicated work is spans that share (parentSpanId, name): the same logical
// operation executed more than once under the same parent. Insertion order
// follows start time, so groups and members are deterministic.
export function duplicatedWork(graph: TraceGraph): DuplicatedWorkGroup[] {
  interface Group {
    parentSpanId: string | null;
    name: string;
    spanIds: string[];
  }
  const groups = new Map<string, Group>();
  for (const id of graph.order) {
    const span = nodeOf(graph, id).span;
    const key = `${span.parentSpanId ?? '<root>'}::${span.name}`;
    const group = groups.get(key);
    if (group === undefined) {
      groups.set(key, { parentSpanId: span.parentSpanId, name: span.name, spanIds: [id] });
    } else {
      group.spanIds.push(id);
    }
  }
  const duplicated: DuplicatedWorkGroup[] = [];
  for (const group of groups.values()) {
    if (group.spanIds.length > 1) {
      duplicated.push(group);
    }
  }
  return duplicated;
}
