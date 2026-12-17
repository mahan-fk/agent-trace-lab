import { readTrace } from '../adapters/trace-io';
import { criticalPath, duplicatedWork, retryAmplification } from '../core/analyze';
import { attributeFailure } from '../core/attribute';
import { buildTraceGraph, nodeOf } from '../core/reconstruct';
import type { TraceGraph } from '../core/types';

function formatMs(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(2);
}

function spanLine(graph: TraceGraph, id: string): string {
  const span = nodeOf(graph, id).span;
  return `  - ${id} ${span.name} [${span.status}]`;
}

// Analyze one trace file and print a forensic summary. Returns the process
// exit code: 0 on success, 1 when the file cannot be read or parsed.
export function runAnalyze(traceJson: string, sink: (line: string) => void = console.log): number {
  const spans = readTrace(traceJson);
  if (!spans.ok) {
    console.error(`error: ${spans.error}`);
    return 1;
  }
  const graph = buildTraceGraph(spans.value);
  if (!graph.ok) {
    console.error(`error: ${graph.error}`);
    return 1;
  }
  const g = graph.value;
  const report = attributeFailure(g);
  const path = criticalPath(g);
  const retry = retryAmplification(g);
  const duplicated = duplicatedWork(g);

  const firstId = g.order[0];
  const traceId = firstId === undefined ? '-' : nodeOf(g, firstId).span.traceId;
  sink(
    `trace ${traceId} | ${g.order.length} spans, ${g.openSpans.length} open, ${g.orphans.length} orphaned`,
  );
  sink(`origins: ${report.origins.length}`);
  for (const id of report.origins) {
    sink(spanLine(g, id));
  }
  sink(`propagated: ${report.propagated.length}`);
  for (const id of report.propagated) {
    sink(spanLine(g, id));
  }
  sink(`cancelled: ${report.cancelled.length}`);
  for (const id of report.cancelled) {
    sink(spanLine(g, id));
  }
  sink(`uncertainty: ${report.uncertainty.length}`);
  for (const entry of report.uncertainty) {
    const span = nodeOf(g, entry.spanId).span;
    sink(`  - ${entry.kind}: ${entry.spanId} ${span.name} (${entry.detail})`);
  }
  sink(`critical path: ${formatMs(path.pathMs)} ms over ${path.pathSpanIds.length} spans`);
  sink(
    `retry amplification: ${retry.amplification.toFixed(2)}x (${retry.retrySpanIds.length} retries / ${retry.logicalOps} logical ops)`,
  );
  const redundant = duplicated.reduce((sum, group) => sum + group.spanIds.length, 0);
  sink(`duplicated work: ${duplicated.length} groups, ${redundant} redundant spans`);
  return 0;
}
