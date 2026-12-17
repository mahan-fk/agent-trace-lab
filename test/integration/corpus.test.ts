import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { readTrace } from '../../src/adapters/trace-io';
import { attributeFailure } from '../../src/core/attribute';
import { buildTraceGraph } from '../../src/core/reconstruct';

const REPO_ROOT = resolve(import.meta.dir, '../..');
const CORPUS_DIR = join(REPO_ROOT, 'fixtures/corpus');

interface Manifest {
  seed: number;
  traces: {
    file: string;
    category: string;
    originSpanIds: string[];
    propagatedCount: number;
    cancelledCount: number;
    orphanCount: number;
    openCount: number;
  }[];
}

function loadManifest(): Manifest {
  return JSON.parse(readFileSync(join(CORPUS_DIR, 'ground-truth.json'), 'utf8')) as Manifest;
}

describe('corpus fixtures', () => {
  test('the category mix matches the plan (25/20/15/10/10/10/10)', () => {
    const manifest = loadManifest();
    const counts = new Map<string, number>();
    for (const entry of manifest.traces) {
      counts.set(entry.category, (counts.get(entry.category) ?? 0) + 1);
    }
    expect(counts.get('clean')).toBe(25);
    expect(counts.get('tool-failure')).toBe(20);
    expect(counts.get('model-error')).toBe(15);
    expect(counts.get('retry-storm')).toBe(10);
    expect(counts.get('orphan-error')).toBe(10);
    expect(counts.get('partial-open')).toBe(10);
    expect(counts.get('multi-branch')).toBe(10);
  });

  test('all 100 traces match ground truth', () => {
    const manifest = loadManifest();
    expect(manifest.traces.length).toBe(100);
    const misses: string[] = [];
    for (const entry of manifest.traces) {
      const spans = readTrace(join(CORPUS_DIR, entry.file));
      if (!spans.ok) {
        misses.push(`${entry.file}: read failed: ${spans.error}`);
        continue;
      }
      const graph = buildTraceGraph(spans.value);
      if (!graph.ok) {
        misses.push(`${entry.file}: graph failed: ${graph.error}`);
        continue;
      }
      const report = attributeFailure(graph.value);
      const g = graph.value;
      const expectedOrigins = [...entry.originSpanIds].sort().join(',');
      const actualOrigins = [...report.origins].sort().join(',');
      if (expectedOrigins !== actualOrigins) {
        misses.push(`${entry.file}: origins [${actualOrigins}] != [${expectedOrigins}]`);
      }
      if (report.propagated.length !== entry.propagatedCount) {
        misses.push(
          `${entry.file}: propagated ${report.propagated.length} != ${entry.propagatedCount}`,
        );
      }
      if (report.cancelled.length !== entry.cancelledCount) {
        misses.push(
          `${entry.file}: cancelled ${report.cancelled.length} != ${entry.cancelledCount}`,
        );
      }
      if (g.orphans.length !== entry.orphanCount) {
        misses.push(`${entry.file}: orphans ${g.orphans.length} != ${entry.orphanCount}`);
      }
      if (g.openSpans.length !== entry.openCount) {
        misses.push(`${entry.file}: open ${g.openSpans.length} != ${entry.openCount}`);
      }
    }
    expect(misses).toEqual([]);
  });

  test('every trace has between 8 and 40 spans', () => {
    const manifest = loadManifest();
    for (const entry of manifest.traces) {
      const spans = readTrace(join(CORPUS_DIR, entry.file));
      expect(spans.ok).toBe(true);
      if (!spans.ok) {
        continue;
      }
      expect(spans.value.length).toBeGreaterThanOrEqual(8);
      expect(spans.value.length).toBeLessThanOrEqual(40);
    }
  });
});
