import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const REPO_ROOT = resolve(import.meta.dir, '../..');
const GENERATOR = join(REPO_ROOT, 'fixtures/generate.ts');
const CORPUS_DIR = join(REPO_ROOT, 'fixtures/corpus');

function generateInto(dir: string): void {
  const run = spawnSync('bun', [GENERATOR, dir], { encoding: 'utf8' });
  expect(run.status).toBe(0);
  if (run.status !== 0) {
    throw new Error(run.stderr ?? 'generator failed');
  }
}

function hashFile(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

describe('generator determinism', () => {
  test('independent runs produce byte-identical output', () => {
    const a = mkdtempSync(join(tmpdir(), 'atl-det-a-'));
    const b = mkdtempSync(join(tmpdir(), 'atl-det-b-'));
    generateInto(a);
    generateInto(b);
    const names = readdirSync(a).sort();
    expect(names.length).toBe(101);
    for (const name of names) {
      expect(hashFile(join(a, name))).toBe(hashFile(join(b, name)));
    }
  });

  test('the committed corpus matches a fresh regeneration', () => {
    const dir = mkdtempSync(join(tmpdir(), 'atl-det-c-'));
    generateInto(dir);
    const committed = readdirSync(CORPUS_DIR).sort();
    expect(committed.length).toBe(101);
    for (const name of committed) {
      expect(hashFile(join(CORPUS_DIR, name))).toBe(hashFile(join(dir, name)));
    }
  });
});
