// Benchmark over the 100-trace corpus: io (read + validate), reconstruct,
// attribute, criticalPath. 3 warmup rounds, 30 measured rounds, hrtime
// timings, nearest-rank p95. Writes results.json and results.csv (no dates,
// so the artifacts stay diff-friendly).

import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { readTrace, readTraceDir } from '../src/adapters/trace-io';
import { criticalPath } from '../src/core/analyze';
import { attributeFailure } from '../src/core/attribute';
import { buildTraceGraph } from '../src/core/reconstruct';
import type { TraceGraph } from '../src/core/types';

const REPO_ROOT = resolve(import.meta.dir, '..');
const CORPUS_DIR = join(REPO_ROOT, 'fixtures/corpus');
const WARMUPS = 3;
const RUNS = 30;

interface Sample {
  name: string;
  medianMs: number;
  p95Ms: number;
  runs: number;
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

// Nearest-rank percentile: the smallest value whose rank is at or above the
// requested quantile (p50 with this definition is the median for odd n and
// the upper middle for even n).
function nearestRank(sorted: number[], quantile: number): number {
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(quantile * sorted.length) - 1));
  return sorted[index] ?? 0;
}

function measure(run: () => void): number[] {
  for (let i = 0; i < WARMUPS; i += 1) {
    run();
  }
  const samples: number[] = [];
  for (let i = 0; i < RUNS; i += 1) {
    const t0 = process.hrtime.bigint();
    run();
    const t1 = process.hrtime.bigint();
    samples.push(Number(t1 - t0) / 1e6);
  }
  return samples;
}

function main(): void {
  const corpus = readTraceDir(CORPUS_DIR);
  if (!corpus.ok) {
    console.error(`error: cannot load corpus: ${corpus.error}`);
    process.exit(1);
  }
  const graphs: TraceGraph[] = [];
  for (const file of corpus.value) {
    const graph = buildTraceGraph(file.spans);
    if (!graph.ok) {
      console.error(`error: corpus trace is invalid: ${graph.error}`);
      process.exit(1);
    }
    graphs.push(graph.value);
  }

  const operations: { name: string; run: () => void }[] = [
    {
      name: 'io',
      run: () => {
        for (const file of corpus.value) {
          readTrace(file.path);
        }
      },
    },
    {
      name: 'reconstruct',
      run: () => {
        for (const file of corpus.value) {
          buildTraceGraph(file.spans);
        }
      },
    },
    {
      name: 'attribute',
      run: () => {
        for (const graph of graphs) {
          attributeFailure(graph);
        }
      },
    },
    {
      name: 'criticalPath',
      run: () => {
        for (const graph of graphs) {
          criticalPath(graph);
        }
      },
    },
  ];

  const samples: Sample[] = [];
  for (const op of operations) {
    const sorted = measure(op.run).sort((a, b) => a - b);
    samples.push({
      name: op.name,
      medianMs: round3(nearestRank(sorted, 0.5)),
      p95Ms: round3(nearestRank(sorted, 0.95)),
      runs: RUNS,
    });
  }

  const payload = {
    operations: samples,
    env: { bunVersion: Bun.version, platform: process.platform },
  };
  writeFileSync(join(REPO_ROOT, 'bench/results.json'), `${JSON.stringify(payload, null, 2)}\n`);
  const csv = [
    'name,medianMs,p95Ms,runs',
    ...samples.map((s) => `${s.name},${s.medianMs},${s.p95Ms},${s.runs}`),
  ].join('\n');
  writeFileSync(join(REPO_ROOT, 'bench/results.csv'), `${csv}\n`);

  console.log(`bench over ${corpus.value.length} traces (median / p95, ms):`);
  for (const s of samples) {
    console.log(
      `  ${s.name.padEnd(13)} ${String(s.medianMs).padStart(8)} / ${String(s.p95Ms).padStart(8)}`,
    );
  }
  console.log(`wrote bench/results.json and bench/results.csv`);
}

main();
