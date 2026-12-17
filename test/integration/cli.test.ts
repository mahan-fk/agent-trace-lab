import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { readTrace } from '../../src/adapters/trace-io';
import { runAnalyze } from '../../src/cli/analyze';
import { runCli } from '../../src/cli/cli';
import { runCorpus } from '../../src/cli/corpus';

const REPO_ROOT = resolve(import.meta.dir, '../..');
const CORPUS_DIR = join(REPO_ROOT, 'fixtures/corpus');
const CLI_ENTRY = join(REPO_ROOT, 'src/cli/index.ts');

interface Manifest {
  traces: {
    file: string;
    category: string;
    originSpanIds: string[];
    propagatedCount: number;
  }[];
}

function firstFailingFixture(): { file: string; origin: string; propagated: number } {
  const manifest = JSON.parse(
    readFileSync(join(CORPUS_DIR, 'ground-truth.json'), 'utf8'),
  ) as Manifest;
  for (const entry of manifest.traces) {
    if (entry.category === 'tool-failure' && entry.originSpanIds[0] !== undefined) {
      return {
        file: entry.file,
        origin: entry.originSpanIds[0],
        propagated: entry.propagatedCount,
      };
    }
  }
  throw new Error('no tool-failure fixture in corpus');
}

describe('CLI exit codes in process', () => {
  test('help exits 0', async () => {
    expect(await runCli(['--help'])).toBe(0);
  });

  test('version exits 0', async () => {
    expect(await runCli(['--version'])).toBe(0);
  });

  test('unknown command is a usage error (exit 2)', async () => {
    expect(await runCli(['bogus'])).toBe(2);
  });

  test('analyze without an argument is a usage error (exit 2)', async () => {
    expect(await runCli(['analyze'])).toBe(2);
  });

  test('unknown option is a usage error (exit 2)', async () => {
    expect(await runCli(['analyze', '--nope', 'x.json'])).toBe(2);
  });

  test('analyze of a missing file exits 1', async () => {
    expect(await runCli(['analyze', join(REPO_ROOT, 'no-such-trace.json')])).toBe(1);
  });

  test('corpus against the committed fixtures exits 0', async () => {
    expect(await runCli(['corpus', '--dir', CORPUS_DIR])).toBe(0);
  });

  test('corpus with a missing directory exits 1', async () => {
    expect(await runCli(['corpus', '--dir', join(REPO_ROOT, 'no-such-corpus')])).toBe(1);
  });
});

describe('analyze output', () => {
  test('a clean trace reports zero origins', () => {
    const lines: string[] = [];
    const code = runAnalyze(join(CORPUS_DIR, 'trace-001.json'), (line) => lines.push(line));
    expect(code).toBe(0);
    expect(lines[0]).toContain('trace ');
    expect(lines).toContain('origins: 0');
    expect(lines.some((line) => line.startsWith('critical path: '))).toBe(true);
    expect(lines.some((line) => line.startsWith('retry amplification: '))).toBe(true);
    expect(lines.some((line) => line.startsWith('duplicated work: '))).toBe(true);
  });

  test('a tool-failure trace names the originating span', () => {
    const failing = firstFailingFixture();
    const lines: string[] = [];
    const code = runAnalyze(join(CORPUS_DIR, failing.file), (line) => lines.push(line));
    expect(code).toBe(0);
    expect(lines).toContain('origins: 1');
    expect(lines.some((line) => line.includes(failing.origin) && line.includes('[error]'))).toBe(
      true,
    );
    expect(lines).toContain(`propagated: ${failing.propagated}`);
  });
});

describe('corpus output', () => {
  test('summary line reports a full match', () => {
    const lines: string[] = [];
    const code = runCorpus(CORPUS_DIR, (line) => lines.push(line));
    expect(code).toBe(0);
    expect(lines[0]).toContain('corpus: ');
    expect(lines[lines.length - 1]).toBe('corpus: 100/100 match');
  });

  test('a doctored corpus is itemized and exits 1', () => {
    const failing = firstFailingFixture();
    const dir = mkdtempSync(join(tmpdir(), 'atl-corpus-'));
    for (const name of readdirSync(CORPUS_DIR)) {
      copyFileSync(join(CORPUS_DIR, name), join(dir, name));
    }
    // Doctor the trace: heal the origin span, so attribution misses it.
    const spans = readTrace(join(dir, failing.file));
    expect(spans.ok).toBe(true);
    if (!spans.ok) {
      throw new Error(spans.error);
    }
    for (const span of spans.value) {
      if (span.spanId === failing.origin) {
        span.status = 'ok';
      }
    }
    writeFileSync(join(dir, failing.file), JSON.stringify(spans.value, null, 2));

    const lines: string[] = [];
    const code = runCorpus(dir, (line) => lines.push(line));
    expect(code).toBe(1);
    expect(lines).toContain(`${failing.file} MISMATCH (tool-failure)`);
    expect(lines.some((line) => line.includes('origins: expected'))).toBe(true);
    expect(lines[lines.length - 1]).toBe('corpus: 99/100 match');
  });
});

describe('CLI subprocess', () => {
  test('--version prints the version and exits 0', () => {
    const run = spawnSync('bun', [CLI_ENTRY, '--version'], { encoding: 'utf8' });
    expect(run.status).toBe(0);
    expect(run.stdout?.trim()).toBe('0.1.0');
  });

  test('--help exits 0', () => {
    const run = spawnSync('bun', [CLI_ENTRY, '--help'], { encoding: 'utf8' });
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('analyze');
    expect(run.stdout).toContain('corpus');
  });

  test('analyze on a real failing fixture exits 0 and shows the origin', () => {
    const failing = firstFailingFixture();
    const run = spawnSync('bun', [CLI_ENTRY, 'analyze', join(CORPUS_DIR, failing.file)], {
      encoding: 'utf8',
    });
    expect(run.status).toBe(0);
    expect(run.stdout).toContain(failing.origin);
  });
});
