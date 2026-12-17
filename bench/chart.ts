// Zero-dependency SVG chart, 760x520, fully deterministic (no dates, no
// randomness; content is derived from the corpus and bench/results.json).
// Panel 1 is a real trace waterfall: the originating failed span is filled
// red #cf222e and the propagated/cancelled blast radius is outlined with
// #1a7f37 borders. Panel 2 shows the bench median latency bars.

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { readTrace } from '../src/adapters/trace-io';
import { criticalPath, retryAmplification } from '../src/core/analyze';
import { attributeFailure } from '../src/core/attribute';
import { buildTraceGraph } from '../src/core/reconstruct';
import type { Span, TraceGraph } from '../src/core/types';

const REPO_ROOT = resolve(import.meta.dir, '..');
const CORPUS_DIR = join(REPO_ROOT, 'fixtures/corpus');
const RESULTS_PATH = join(REPO_ROOT, 'bench/results.json');
const OUT_PATH = join(REPO_ROOT, 'bench/chart.svg');

const WIDTH = 760;
const HEIGHT = 520;
const ORIGIN_FILL = '#cf222e';
const BLAST_FILL = '#dafbe1';
const BLAST_STROKE = '#1a7f37';
const OK_FILL = '#0969da';
const OPEN_FILL = '#afb8c1';
const GRID = '#eaeef2';
const BORDER = '#d0d7de';
const TEXT = '#1f2328';
const MUTED = '#59636e';

function esc(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function text(
  x: number,
  y: number,
  content: string,
  size: number,
  weight: 'normal' | 'bold' = 'normal',
  fill: string = TEXT,
  anchor: 'start' | 'end' | 'middle' = 'start',
): string {
  return `<text x="${x}" y="${y}" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="${size}" font-weight="${weight}" fill="${fill}" text-anchor="${anchor}">${esc(content)}</text>`;
}

function rect(
  x: number,
  y: number,
  w: number,
  h: number,
  fill: string,
  stroke = 'none',
  strokeWidth = 0,
): string {
  const outline = stroke === 'none' ? '' : ` stroke="${stroke}" stroke-width="${strokeWidth}"`;
  return `<rect x="${x}" y="${y}" width="${Math.max(1, w)}" height="${Math.max(1, h)}" fill="${fill}"${outline} rx="1"/>`;
}

interface Picked {
  file: string;
  category: string;
  graph: TraceGraph;
}

// Deterministic trace selection: the first corpus trace that shows a full
// failure story (an origin plus a visible propagated and cancelled blast
// radius) in a readable size, relaxing requirements only if none qualifies.
interface Preference {
  origins: number;
  propagated: number;
  cancelled: number;
  maxSpans: number;
}

function pickTrace(): Picked {
  const manifest = JSON.parse(readFileSync(join(CORPUS_DIR, 'ground-truth.json'), 'utf8')) as {
    traces: { file: string; category: string }[];
  };
  const prefs: Preference[] = [
    { origins: 1, propagated: 1, cancelled: 1, maxSpans: 26 },
    { origins: 1, propagated: 0, cancelled: 3, maxSpans: 26 },
    { origins: 1, propagated: 1, cancelled: 0, maxSpans: 40 },
    { origins: 1, propagated: 0, cancelled: 0, maxSpans: 40 },
  ];
  for (const pref of prefs) {
    for (const entry of manifest.traces) {
      const spans = readTrace(join(CORPUS_DIR, entry.file));
      if (!spans.ok) {
        continue;
      }
      const graph = buildTraceGraph(spans.value);
      if (!graph.ok) {
        continue;
      }
      const report = attributeFailure(graph.value);
      if (
        report.origins.length >= pref.origins &&
        report.propagated.length >= pref.propagated &&
        report.cancelled.length >= pref.cancelled &&
        graph.value.order.length <= pref.maxSpans
      ) {
        return { file: entry.file, category: entry.category, graph: graph.value };
      }
    }
  }
  throw new Error('no corpus trace with a failure to visualize');
}

function waterfall(panel: Picked): string {
  const g = panel.graph;
  const report = attributeFailure(g);
  const originSet = new Set(report.origins);
  const blastSet = new Set([...report.propagated, ...report.cancelled]);
  const openSet = new Set(g.openSpans);

  const barsX = 176;
  const barsW = 276;
  const topY = 58;
  const laneH = Math.min(12, Math.floor(400 / g.order.length));
  const spans = g.order.map((id) => g.nodes[id]?.span).filter((s): s is Span => s !== undefined);
  const minStart = spans.reduce((min, s) => Math.min(min, s.startTime), Number.POSITIVE_INFINITY);
  const closedEnds = spans.filter((s) => s.endTime !== null).map((s) => s.endTime as number);
  const maxEnd = closedEnds.length > 0 ? Math.max(...closedEnds) : minStart + 1;
  const domain = Math.max(1, maxEnd - minStart);

  const parts: string[] = [];
  parts.push(text(14, 50, 'trace waterfall (start-time order)', 10, 'bold', MUTED));

  // Grid lines and relative-time ticks.
  for (let i = 0; i <= 4; i += 1) {
    const x = barsX + (barsW * i) / 4;
    parts.push(
      `<line x1="${x}" y1="${topY - 6}" x2="${x}" y2="${topY + laneH * spans.length + 2}" stroke="${GRID}" stroke-width="1"/>`,
    );
    parts.push(
      text(
        x,
        topY + laneH * spans.length + 14,
        `${Math.round((domain * i) / 4)}ms`,
        8,
        'normal',
        MUTED,
        'middle',
      ),
    );
  }

  spans.forEach((span, i) => {
    const y = topY + i * laneH;
    const depth = g.nodes[span.spanId]?.depth ?? 0;
    const label = `${span.name.length > 17 ? span.name.slice(0, 16) : span.name}`;
    const labelFill = originSet.has(span.spanId)
      ? ORIGIN_FILL
      : blastSet.has(span.spanId)
        ? BLAST_STROKE
        : MUTED;
    parts.push(text(14 + depth * 7, y + 9, label, 9, 'normal', labelFill));

    const startOffset = ((span.startTime - minStart) / domain) * barsW;
    const endX = span.endTime === null ? barsW : ((span.endTime - minStart) / domain) * barsW;
    const w = Math.max(2, endX - startOffset);
    const x = barsX + startOffset;
    if (originSet.has(span.spanId)) {
      parts.push(rect(x, y, w, Math.max(2, laneH - 3), ORIGIN_FILL));
    } else if (blastSet.has(span.spanId)) {
      parts.push(rect(x, y, w, Math.max(2, laneH - 3), BLAST_FILL, BLAST_STROKE, 1.5));
    } else if (openSet.has(span.spanId)) {
      parts.push(rect(x, y, w, Math.max(2, laneH - 3), OPEN_FILL));
    } else {
      parts.push(rect(x, y, w, Math.max(2, laneH - 3), OK_FILL));
    }
  });

  const legendY = topY + laneH * spans.length + 30;
  parts.push(rect(16, legendY, 10, 10, ORIGIN_FILL));
  parts.push(text(32, legendY + 9, 'originating failure', 9));
  parts.push(rect(16, legendY + 16, 10, 10, BLAST_FILL, BLAST_STROKE, 1.5));
  parts.push(text(32, legendY + 25, 'propagated / cancelled blast radius', 9));
  parts.push(rect(250, legendY, 10, 10, OK_FILL));
  parts.push(text(266, legendY + 9, 'ok span', 9));
  parts.push(rect(250, legendY + 16, 10, 10, OPEN_FILL));
  parts.push(text(266, legendY + 25, 'open span', 9));
  return parts.join('\n');
}

function benchBars(): string {
  if (!existsSync(RESULTS_PATH)) {
    throw new Error(`bench/results.json not found; run 'bun run bench' first`);
  }
  const results = JSON.parse(readFileSync(RESULTS_PATH, 'utf8')) as {
    operations: { name: string; medianMs: number; p95Ms: number }[];
  };
  const parts: string[] = [];
  parts.push(text(496, 50, 'bench medians over corpus', 10, 'bold', MUTED));
  const maxMedian = Math.max(...results.operations.map((op) => op.medianMs), 0.001);
  results.operations.forEach((op, i) => {
    const y = 78 + i * 44;
    const barMax = 150;
    const w = Math.max(2, (op.medianMs / maxMedian) * barMax);
    parts.push(text(496, y + 4, op.name, 10, 'normal', TEXT));
    parts.push(rect(496, y + 10, w, 12, '#8250df'));
    parts.push(text(496 + w + 6, y + 20, `${op.medianMs.toFixed(3)} ms`, 9, 'normal', MUTED));
    parts.push(text(496, y + 34, `p95 ${op.p95Ms.toFixed(3)} ms, 30 runs`, 8, 'normal', MUTED));
  });
  return parts.join('\n');
}

function main(): void {
  const picked = pickTrace();
  const g = picked.graph;
  const path = criticalPath(g);
  const retry = retryAmplification(g);
  const report = attributeFailure(g);

  const svg: string[] = [];
  svg.push(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}" viewBox="0 0 ${WIDTH} ${HEIGHT}" role="img" aria-label="agent-trace-lab failure forensics chart">`,
  );
  svg.push('<title>agent-trace-lab failure forensics chart</title>');
  svg.push(`<rect width="${WIDTH}" height="${HEIGHT}" fill="#ffffff"/>`);
  svg.push(
    text(14, 24, `agent-trace-lab forensics: ${picked.file} (${picked.category})`, 13, 'bold'),
  );
  svg.push(
    text(
      14,
      40,
      `${g.order.length} spans | origins ${report.origins.length} | propagated ${report.propagated.length} | cancelled ${report.cancelled.length} | critical path ${Math.round(path.pathMs)}ms | retry amplification ${retry.amplification.toFixed(2)}x`,
      9,
      'normal',
      MUTED,
    ),
  );
  svg.push(`<rect x="10" y="36" width="460" height="470" fill="none" stroke="${BORDER}"/>`);
  svg.push(`<rect x="485" y="36" width="265" height="470" fill="none" stroke="${BORDER}"/>`);
  svg.push(waterfall(picked));
  svg.push(benchBars());
  svg.push('</svg>');
  writeFileSync(OUT_PATH, `${svg.join('\n')}\n`);
  console.log(`wrote ${OUT_PATH} (${picked.file}: ${g.order.length} spans)`);
}

main();
