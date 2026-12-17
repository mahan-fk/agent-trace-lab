import { buildTraceGraph } from '../src/core/reconstruct';
import type { Span, TraceGraph } from '../src/core/types';

// Minimal span factory: ids and timings are always explicit, everything else
// defaults to a closed ok internal span with no parent.
export function makeSpan(
  spanId: string,
  startTime: number,
  endTime: number | null,
  overrides: Partial<Span> = {},
): Span {
  return {
    traceId: 't0000000000000000000000000000000',
    spanId,
    parentSpanId: null,
    name: 'op',
    kind: 'internal',
    startTime,
    endTime,
    status: 'ok',
    attributes: {},
    events: [],
    ...overrides,
  };
}

// Unwrap the Result in tests: a failure here is a test bug, not a finding.
export function graphOf(spans: Span[]): TraceGraph {
  const result = buildTraceGraph(spans);
  if (!result.ok) {
    throw new Error(`expected ok graph, got: ${result.error}`);
  }
  return result.value;
}
