// Structural span model for OTel-compatible JSON agent traces.
// Attribution logic keys on span structure only (ids, parent links, status,
// timing); attribute names are never interpreted as semantic conventions.

export type AttributeValue = string | number | boolean;

export interface SpanEvent {
  name: string;
  ts: number;
}

export type SpanStatus = 'ok' | 'error' | 'cancelled';

export interface Span {
  traceId: string;
  spanId: string;
  parentSpanId: string | null;
  name: string;
  kind: string;
  /** Epoch milliseconds. */
  startTime: number;
  /** Epoch milliseconds, or null while the span is still open. */
  endTime: number | null;
  status: SpanStatus;
  attributes: Record<string, AttributeValue>;
  events: SpanEvent[];
}

// Failure is part of the domain: readers, validators and the graph builder all
// report problems as values instead of throwing.
export type Result<T> = { ok: true; value: T } | { ok: false; error: string };

export interface SpanNode {
  span: Span;
  spanId: string;
  /** Child span ids in start-time order. */
  children: string[];
  depth: number;
}

// Parent pointers resolve to real nodes everywhere except across the orphan
// boundary: orphans (parent id set but absent) act as roots of their subtrees.
export interface TraceGraph {
  nodes: Record<string, SpanNode>;
  /** All span ids in start-time order (arrival order is irrelevant). */
  order: string[];
  /** Span ids whose parentSpanId is null, in start-time order. */
  roots: string[];
  /** Span ids whose parentSpanId is set but absent from the trace. */
  orphans: string[];
  /** Span ids whose endTime is null (still open). */
  openSpans: string[];
  /** Maximum node depth; a root or orphan has depth 0. */
  depth: number;
}

export interface CriticalPath {
  pathMs: number;
  pathSpanIds: string[];
}

export interface RetryReport {
  retrySpanIds: string[];
  logicalOps: number;
  amplification: number;
}

export interface DuplicatedWorkGroup {
  parentSpanId: string | null;
  name: string;
  spanIds: string[];
}

export type UncertaintyKind = 'orphan-error' | 'open-error' | 'multi-origin';

export interface UncertaintyEntry {
  kind: UncertaintyKind;
  spanId: string;
  detail: string;
}

// ORIGINS: error spans with no error-status descendant (the deepest failure;
// children close before parents, so the deepest error failed first).
// PROPAGATED: error spans whose subtree contains a deeper error (the failure
// bubbled up into them). CANCELLED: every cancelled span.
export interface FailureReport {
  origins: string[];
  propagated: string[];
  cancelled: string[];
  uncertainty: UncertaintyEntry[];
}

export function ok<T>(value: T): Result<T> {
  return { ok: true, value };
}

export function err<T>(error: string): Result<T> {
  return { ok: false, error };
}
