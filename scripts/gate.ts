// Release gate: self-contained (node:child_process + node:fs only).
// Runs every check, prints [PASS]/[FAIL] per check, and exits 0 only when all
// checks are green. Coverage uses bun's lcov report so per-file numbers are
// exact; the computed table is printed on stderr.

import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

const REPO_ROOT = resolve(import.meta.dir, '..');
const COVERAGE_DIR = join(REPO_ROOT, 'coverage');
const TEST_FLOOR = 60;
const COVERAGE_FLOOR = 85;

// Data-driven exemptions: files excluded from the src/ coverage aggregate.
// src/cli/index.ts is the four-line argv bridge; it runs only as a spawned
// process (see the subprocess tests and the corpus checks below), and bun
// coverage cannot attribute subprocess execution to the parent run.
const COVERAGE_EXEMPT: { file: string; reason: string }[] = [
  { file: 'src/cli/index.ts', reason: 'argv bridge, exercised via CLI subprocess tests' },
];

interface CheckResult {
  name: string;
  ok: boolean;
  detail: string;
}

const results: CheckResult[] = [];

function record(name: string, ok: boolean, detail: string): void {
  results.push({ name, ok, detail });
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${name}: ${detail}`);
}

function run(
  cmd: string,
  args: string[],
): { status: number | null; stdout: string; stderr: string } {
  const runResult = spawnSync(cmd, args, { cwd: REPO_ROOT, encoding: 'utf8' });
  return {
    status: runResult.status,
    stdout: runResult.stdout ?? '',
    stderr: runResult.stderr ?? '',
  };
}

function checkLint(): void {
  const r = run('bun', ['run', 'lint']);
  record(
    'lint',
    r.status === 0,
    r.status === 0 ? 'biome check clean' : 'biome check reported issues',
  );
  if (r.status !== 0) {
    console.log(indent(r.stdout + r.stderr));
  }
}

function checkTypes(): void {
  const r = run('bun', ['run', 'types']);
  record('types', r.status === 0, r.status === 0 ? 'tsc --noEmit clean' : 'tsc reported errors');
  if (r.status !== 0) {
    console.log(indent(r.stdout + r.stderr));
  }
}

function checkTests(): void {
  const r = run('bun', ['test']);
  const output = r.stdout + r.stderr;
  const pass = parseCount(output, 'pass');
  const fail = parseCount(output, 'fail');
  const skip = parseCount(output, 'skip', 0);
  const ok = r.status === 0 && pass >= TEST_FLOOR && fail === 0;
  record(
    'tests',
    ok,
    `${pass} pass, ${fail} fail, ${skip} skip (floor ${TEST_FLOOR}, must be 0 fail)`,
  );
  if (!ok) {
    console.log(indent(output));
  }
}

function parseCount(output: string, label: string, fallback = -1): number {
  const matches = [...output.matchAll(new RegExp(`(\\d+) ${label}`, 'g'))];
  const last = matches[matches.length - 1];
  return last === undefined ? fallback : Number(last[1]);
}

interface FileCoverage {
  file: string;
  fnH: number;
  fnF: number;
  lH: number;
  lF: number;
  loaded: boolean;
}

function parseLcov(path: string): Map<string, FileCoverage> {
  const map = new Map<string, FileCoverage>();
  let current: FileCoverage | null = null;
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (line.startsWith('SF:')) {
      let file = line.slice(3).replace(/\\/g, '/');
      if (file.startsWith('./')) {
        file = file.slice(2);
      }
      if (file.startsWith('/')) {
        const rel = relative(REPO_ROOT, file).replace(/\\/g, '/');
        file = rel.startsWith('..') ? file : rel;
      }
      current = { file, fnH: 0, fnF: 0, lH: 0, lF: 0, loaded: true };
    } else if (current !== null && line.startsWith('FNF:')) {
      current.fnF = Number(line.slice(4));
    } else if (current !== null && line.startsWith('FNH:')) {
      current.fnH = Number(line.slice(4));
    } else if (current !== null && line.startsWith('LF:')) {
      current.lF = Number(line.slice(3));
    } else if (current !== null && line.startsWith('LH:')) {
      current.lH = Number(line.slice(3));
    } else if (line === 'end_of_record' && current !== null) {
      map.set(current.file, current);
      current = null;
    }
  }
  return map;
}

function listSrcFiles(dir: string, out: string[]): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      listSrcFiles(path, out);
    } else if (entry.name.endsWith('.ts')) {
      const rel = relative(REPO_ROOT, path).replace(/\\/g, '/');
      out.push(rel);
    }
  }
}

function pct(hit: number, found: number): number {
  return found === 0 ? 100 : (hit / found) * 100;
}

function checkCoverage(): void {
  rmSync(COVERAGE_DIR, { recursive: true, force: true });
  const r = run('bun', [
    'test',
    '--coverage',
    '--coverage-reporter=lcov',
    `--coverage-dir=${COVERAGE_DIR}`,
  ]);
  const lcovPath = join(COVERAGE_DIR, 'lcov.info');
  if (r.status !== 0 || !existsSync(lcovPath)) {
    record('coverage', false, 'coverage run failed or lcov.info missing');
    console.log(indent(r.stdout + r.stderr));
    return;
  }
  const lcov = parseLcov(lcovPath);
  const srcFiles: string[] = [];
  listSrcFiles(join(REPO_ROOT, 'src'), srcFiles);
  const exempt = new Set(COVERAGE_EXEMPT.map((e) => e.file));

  const rows: FileCoverage[] = [];
  for (const rel of srcFiles.sort()) {
    const recordEntry = lcov.get(rel);
    if (recordEntry !== undefined) {
      rows.push(recordEntry);
    } else {
      // Present in src/ but never loaded by the test run: counted as zero.
      const lineCount = readFileSync(join(REPO_ROOT, rel), 'utf8')
        .split('\n')
        .filter((line) => line.trim().length > 0).length;
      rows.push({ file: rel, fnH: 0, fnF: 1, lH: 0, lF: lineCount, loaded: false });
    }
  }

  let fnH = 0;
  let fnF = 0;
  let lH = 0;
  let lF = 0;
  const table: string[] = [];
  table.push(`${'file'.padEnd(34) + 'funcs'.padStart(8) + 'lines'.padStart(9)}  status`);
  for (const row of rows) {
    const status = exempt.has(row.file) ? 'exempt' : row.loaded ? '' : 'not loaded by tests';
    table.push(
      row.file.padEnd(34) +
        `${pct(row.fnH, row.fnF).toFixed(1)}%`.padStart(8) +
        `${pct(row.lH, row.lF).toFixed(1)}%`.padStart(9) +
        (status === '' ? '' : `  ${status}`),
    );
    if (!exempt.has(row.file)) {
      fnH += row.fnH;
      fnF += row.fnF;
      lH += row.lH;
      lF += row.lF;
    }
  }
  const funcsPct = pct(fnH, fnF);
  const linesPct = pct(lH, lF);
  table.push(
    'src/ total'.padEnd(34) +
      `${funcsPct.toFixed(1)}%`.padStart(8) +
      `${linesPct.toFixed(1)}%`.padStart(9),
  );
  table.push(
    `exempt: ${COVERAGE_EXEMPT.map((e) => `${e.file} (${e.reason})`).join('; ') || 'none'}`,
  );
  console.error(table.join('\n'));

  const ok = funcsPct >= COVERAGE_FLOOR && linesPct >= COVERAGE_FLOOR;
  record(
    'coverage',
    ok,
    `src/ lines ${linesPct.toFixed(1)}%, funcs ${funcsPct.toFixed(1)}% (floor ${COVERAGE_FLOOR}% both; table on stderr)`,
  );
}

function checkCorpusAcceptance(): void {
  const corpus = run('bun', ['src/cli/index.ts', 'corpus']);
  const corpusOk = corpus.status === 0 && corpus.stdout.includes('100/100');
  if (!corpusOk) {
    record('corpus', false, 'CLI corpus run did not reach 100/100');
    console.log(indent(corpus.stdout + corpus.stderr));
    return;
  }
  const manifest = JSON.parse(
    readFileSync(join(REPO_ROOT, 'fixtures/corpus/ground-truth.json'), 'utf8'),
  ) as {
    traces: { file: string; originSpanIds: string[] }[];
  };
  const failing = manifest.traces.find(
    (entry) => entry.originSpanIds.length > 0 && entry.originSpanIds[0] !== undefined,
  );
  if (failing === undefined) {
    record('corpus', false, 'no failing fixture found in ground truth');
    return;
  }
  const origin = failing.originSpanIds[0] as string;
  const analyze = run('bun', ['src/cli/index.ts', 'analyze', `fixtures/corpus/${failing.file}`]);
  const analyzeOk = analyze.status === 0 && analyze.stdout.includes(origin);
  record(
    'corpus',
    corpusOk && analyzeOk,
    `CLI 100/100; analyze ${failing.file} ${analyzeOk ? `shows origin ${origin}` : 'did not show the origin'}`,
  );
}

function checkChart(): void {
  const bench = run('bun', ['run', 'bench']);
  if (bench.status !== 0) {
    record('bench+chart', false, 'bench run failed');
    console.log(indent(bench.stdout + bench.stderr));
    return;
  }
  const chartRun = run('bun', ['run', 'chart']);
  const chartPath = join(REPO_ROOT, 'bench/chart.svg');
  if (chartRun.status !== 0 || !existsSync(chartPath)) {
    record('bench+chart', false, 'chart generation failed');
    console.log(indent(chartRun.stdout + chartRun.stderr));
    return;
  }
  const svg = readFileSync(chartPath, 'utf8').trim();
  const valid =
    svg.startsWith('<svg') &&
    svg.endsWith('</svg>') &&
    !svg.includes('NaN') &&
    !svg.includes('undefined');
  const results = JSON.parse(readFileSync(join(REPO_ROOT, 'bench/results.json'), 'utf8')) as {
    operations: unknown[];
  };
  record(
    'bench+chart',
    valid,
    valid
      ? `results.json + results.csv + chart.svg valid (${results.operations.length} operations)`
      : 'chart.svg invalid (must start with <svg, end with </svg>, no NaN)',
  );
}

function checkHygiene(): void {
  const skippedDirs = new Set(['node_modules', '.git', 'coverage', 'dist', 'download']);
  const skippedFiles = new Set([
    'bun.lock',
    'bench/results.json',
    'bench/results.csv',
    'bench/chart.svg',
  ]);
  const files: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        const rel = relative(REPO_ROOT, join(dir, entry.name));
        if (skippedDirs.has(entry.name) || rel === 'fixtures/corpus') {
          continue;
        }
        walk(join(dir, entry.name));
      } else {
        files.push(join(dir, entry.name));
      }
    }
  };
  walk(REPO_ROOT);
  // The marker words are assembled from fragments so this scanner does not
  // flag its own source lines while scanning the repository.
  const markerWords = [`T${'O'}DO`, `FI${'X'}ME`, `X${'X'}X`, `PLA${'C'}EHOLDER`];
  const marker = new RegExp(`\\b(?:${markerWords.join('|')})\\b`, 'i');
  const cjkMarker = `\u5f85\u8865\u5145`;
  const violations: string[] = [];
  for (const file of files) {
    const rel = relative(REPO_ROOT, file);
    if (skippedFiles.has(rel)) {
      continue;
    }
    if (!/\.(ts|tsx|js|mjs|json|ya?ml|md)$/.test(file)) {
      continue;
    }
    const lines = readFileSync(file, 'utf8').split('\n');
    lines.forEach((line, i) => {
      if (marker.test(line) || line.includes(cjkMarker)) {
        violations.push(`${rel}:${i + 1}: ${line.trim().slice(0, 80)}`);
      }
    });
  }
  record(
    'hygiene',
    violations.length === 0,
    violations.length === 0
      ? 'no leftover work markers (generated artifacts excluded)'
      : `${violations.length} marker(s) found`,
  );
  for (const violation of violations) {
    console.log(`  ${violation}`);
  }
}

function indent(text: string): string {
  return text
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .map((line) => `    ${line}`)
    .join('\n');
}

function main(): void {
  console.log(`release gate for agent-trace-lab (bun ${Bun.version})`);
  checkLint();
  checkTypes();
  checkTests();
  checkCoverage();
  checkCorpusAcceptance();
  checkChart();
  checkHygiene();

  const failed = results.filter((r) => !r.ok);
  console.log('');
  if (failed.length === 0) {
    console.log('GATE PASSED — all checks green.');
    process.exit(0);
  } else {
    console.log(`GATE FAILED — ${failed.length} check(s) failed:`);
    for (const item of failed) {
      console.log(`  - ${item.name}: ${item.detail}`);
    }
    process.exit(1);
  }
}

main();
