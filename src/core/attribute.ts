import { byDepthDesc, nodeOf } from './reconstruct';
import type { FailureReport, TraceGraph, UncertaintyEntry } from './types';

// Failure attribution, structure only.
//
// Children close before their parents, so in a chain of error spans the
// deepest one is the first failure in causal order. That yields:
//   ORIGINS     error spans with no error-status descendant (deepest error)
//   PROPAGATED  error spans whose subtree contains a deeper error; their
//               failure bubbled up from the origin below
//   CANCELLED   every cancelled span
// Anything that cannot be attributed with confidence lands in uncertainty
// (orphan subtrees containing errors, open error spans, ambiguous origins).
export function attributeFailure(graph: TraceGraph): FailureReport {
  const origins: string[] = [];
  const propagated: string[] = [];
  const cancelled: string[] = [];
  const uncertainty: UncertaintyEntry[] = [];

  // Bottom-up aggregates in depth order: children are always processed
  // before their parents, so no recursion is needed (deep trees stay safe).
  const subtreeError: Record<string, boolean> = {};
  const subtreeErrorCount: Record<string, number> = {};
  for (const id of byDepthDesc(graph)) {
    const node = nodeOf(graph, id);
    let hasError = node.span.status === 'error';
    let count = hasError ? 1 : 0;
    for (const childId of node.children) {
      if (subtreeError[childId] === true) {
        hasError = true;
      }
      count += subtreeErrorCount[childId] ?? 0;
    }
    subtreeError[id] = hasError;
    subtreeErrorCount[id] = count;
  }

  for (const id of graph.order) {
    const node = nodeOf(graph, id);
    const span = node.span;
    if (span.status === 'error') {
      const hasErrorDescendant = node.children.some((childId) => subtreeError[childId] === true);
      if (hasErrorDescendant) {
        propagated.push(id);
      } else {
        origins.push(id);
      }
    }
    if (span.status === 'cancelled') {
      cancelled.push(id);
    }
  }

  // Uncertainty, kind by kind, in start-time order: an error inside an orphan
  // subtree lost its parent context, an open error span may be a timeout or a
  // truncated export, and an error with multiple failing child branches
  // cannot be pinned on a single child.
  const orphanSet = new Set<string>(graph.orphans);
  for (const id of graph.order) {
    if (orphanSet.has(id) && (subtreeErrorCount[id] ?? 0) > 0) {
      uncertainty.push({
        kind: 'orphan-error',
        spanId: id,
        detail: `subtree contains ${subtreeErrorCount[id]} error span(s); parent context missing`,
      });
    }
  }
  for (const id of graph.order) {
    const span = nodeOf(graph, id).span;
    if (span.status === 'error' && span.endTime === null) {
      uncertainty.push({
        kind: 'open-error',
        spanId: id,
        detail: 'error span never closed; failure may be a timeout or truncated export',
      });
    }
  }
  for (const id of graph.order) {
    const node = nodeOf(graph, id);
    if (node.span.status !== 'error') {
      continue;
    }
    const failingBranches = node.children.filter(
      (childId) => subtreeError[childId] === true,
    ).length;
    if (failingBranches >= 2) {
      uncertainty.push({
        kind: 'multi-origin',
        spanId: id,
        detail: `${failingBranches} child branches contain failures; attribution is ambiguous`,
      });
    }
  }

  return { origins, propagated, cancelled, uncertainty };
}
