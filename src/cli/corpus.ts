import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { readTrace } from '../adapters/trace-io';
import { attributeFailure } from '../core/attribute';
import { buildTraceGraph } from '../core/reconstruct';

interface GroundTruthEntry {
  file: string;
  category: string;
  originSpanIds: string[];
  propagatedCount: number;
  cancelledCount: number;
  orphanCount: number;
  openCount: number;
}

function parseManifest(raw: unknown): GroundTruthEntry[] | null {
  if (typeof raw !== 'object' || raw === null) {
    return null;
  }
  const traces = (raw as { traces?: unknown }).traces;
  if (!Array.isArray(traces)) {
    return null;
  }
  const entries: GroundTruthEntry[] = [];
  for (const item of traces) {
    if (typeof item !== 'object' || item === null) {
      return null;
    }
    const record = item as Record<string, unknown>;
    if (
      typeof record.file !== 'string' ||
      typeof record.category !== 'string' ||
      !Array.isArray(record.originSpanIds) ||
      !record.originSpanIds.every((id) => typeof id === 'string') ||
      typeof record.propagatedCount !== 'number' ||
      typeof record.cancelledCount !== 'number' ||
      typeof record.orphanCount !== 'number' ||
      typeof record.openCount !== 'number'
    ) {
      return null;
    }
    entries.push({
      file: record.file,
      category: record.category,
      originSpanIds: record.originSpanIds as string[],
      propagatedCount: record.propagatedCount,
      cancelledCount: record.cancelledCount,
      orphanCount: record.orphanCount,
      openCount: record.openCount,
    });
  }
  return entries;
}

// Compare the analyzer against one ground-truth entry. Returns null on a full
// match, otherwise the itemized list of misses.
function checkTrace(dir: string, entry: GroundTruthEntry): string[] | null {
  const spans = readTrace(join(dir, entry.file));
  if (!spans.ok) {
    return [`read failed: ${spans.error}`];
  }
  const graph = buildTraceGraph(spans.value);
  if (!graph.ok) {
    return [`graph failed: ${graph.error}`];
  }
  const g = graph.value;
  const report = attributeFailure(g);
  const misses: string[] = [];

  const expected = [...entry.originSpanIds].sort().join(',');
  const actual = [...report.origins].sort().join(',');
  if (expected !== actual) {
    misses.push(
      `origins: expected [${[...entry.originSpanIds].sort().join(', ')}] got [${[...report.origins].sort().join(', ')}]`,
    );
  }
  if (report.propagated.length !== entry.propagatedCount) {
    misses.push(`propagated: expected ${entry.propagatedCount} got ${report.propagated.length}`);
  }
  if (report.cancelled.length !== entry.cancelledCount) {
    misses.push(`cancelled: expected ${entry.cancelledCount} got ${report.cancelled.length}`);
  }
  if (g.orphans.length !== entry.orphanCount) {
    misses.push(`orphans: expected ${entry.orphanCount} got ${g.orphans.length}`);
  }
  if (g.openSpans.length !== entry.openCount) {
    misses.push(`open: expected ${entry.openCount} got ${g.openSpans.length}`);
  }
  return misses.length === 0 ? null : misses;
}

// Run the whole corpus and compare every trace against ground truth. Prints
// one line per trace plus itemized misses; exit code 0 only on a full match.
export function runCorpus(dir: string, sink: (line: string) => void = console.log): number {
  const manifestPath = join(dir, 'ground-truth.json');
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(manifestPath, 'utf8'));
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    console.error(`error: cannot read corpus manifest ${manifestPath} (${reason})`);
    return 1;
  }
  const entries = parseManifest(raw);
  if (entries === null) {
    console.error(`error: ${manifestPath} is not a valid ground-truth manifest`);
    return 1;
  }

  sink(`corpus: ${dir} (${entries.length} traces)`);
  let matched = 0;
  for (const entry of entries) {
    const misses = checkTrace(dir, entry);
    if (misses === null) {
      matched += 1;
      sink(`${entry.file} ok (${entry.category})`);
    } else {
      sink(`${entry.file} MISMATCH (${entry.category})`);
      for (const miss of misses) {
        sink(`  ${miss}`);
      }
    }
  }
  sink(`corpus: ${matched}/${entries.length} match`);
  return matched === entries.length ? 0 : 1;
}
