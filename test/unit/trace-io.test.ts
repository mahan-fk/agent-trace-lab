import { describe, expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { readTrace, readTraceDir } from '../../src/adapters/trace-io';

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), 'agent-trace-lab-'));
}

describe('readTrace', () => {
  test('reads a valid trace file', () => {
    const dir = tempDir();
    const path = join(dir, 't.json');
    writeFileSync(
      path,
      JSON.stringify([
        {
          traceId: 't1',
          spanId: 'a',
          parentSpanId: null,
          name: 'agent.run',
          kind: 'internal',
          startTime: 1,
          endTime: 2,
          status: 'ok',
          attributes: { mode: 'auto' },
          events: [],
        },
        {
          traceId: 't1',
          spanId: 'b',
          parentSpanId: 'a',
          name: 'tool.fetch',
          kind: 'client',
          startTime: 2,
          endTime: 3,
          status: 'error',
          attributes: {},
          events: [{ name: 'retry', ts: 2 }],
        },
      ]),
    );
    const result = readTrace(path);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      throw new Error(result.error);
    }
    expect(result.value.length).toBe(2);
    expect(result.value[1]?.name).toBe('tool.fetch');
  });

  test('accepts an object with a spans array', () => {
    const dir = tempDir();
    const path = join(dir, 'wrapped.json');
    writeFileSync(path, JSON.stringify({ spans: [] }));
    const result = readTrace(path);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      throw new Error(result.error);
    }
    expect(result.value).toEqual([]);
  });

  test('missing file reports the path', () => {
    const result = readTrace(join(tempDir(), 'nope.json'));
    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error('expected error');
    }
    expect(result.error).toContain('cannot read file');
  });

  test('invalid JSON reports the parse failure', () => {
    const dir = tempDir();
    const path = join(dir, 'bad.json');
    writeFileSync(path, '{"spans": [');
    const result = readTrace(path);
    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error('expected error');
    }
    expect(result.error).toContain('invalid JSON');
  });

  test('top-level shape that is not a span list is rejected', () => {
    const dir = tempDir();
    const path = join(dir, 'shape.json');
    writeFileSync(path, JSON.stringify({ resource: {} }));
    const result = readTrace(path);
    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error('expected error');
    }
    expect(result.error).toContain('expected a JSON array of spans');
  });

  test('collects every span problem joined with semicolons', () => {
    const dir = tempDir();
    const path = join(dir, 'problems.json');
    writeFileSync(
      path,
      JSON.stringify([
        { spanId: 'a', name: 'x', kind: 'internal', startTime: 1, endTime: 2 },
        { spanId: 'b', parentSpanId: 'a', name: 'y', kind: 'internal', startTime: 3, endTime: 2 },
      ]),
    );
    const result = readTrace(path);
    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error('expected error');
    }
    expect(result.error).toContain('span[0]');
    expect(result.error).toContain('span[1]');
    expect(result.error).toContain('; ');
  });

  test('rejects endTime before startTime', () => {
    const dir = tempDir();
    const path = join(dir, 'time.json');
    writeFileSync(path, JSON.stringify([{ spanId: 'a', startTime: 10, endTime: 5, status: 'ok' }]));
    const result = readTrace(path);
    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error('expected error');
    }
    expect(result.error).toContain('endTime precedes startTime');
  });

  test('rejects non-finite numbers arriving through JSON (1e999)', () => {
    const dir = tempDir();
    const path = join(dir, 'inf.json');
    writeFileSync(path, '[{"spanId": "a", "startTime": 0, "endTime": 1e999, "status": "ok"}]');
    const result = readTrace(path);
    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error('expected error');
    }
    expect(result.error).toContain('endTime must be null or a finite number');
  });

  test('rejects nested attribute values and malformed events', () => {
    const dir = tempDir();
    const path = join(dir, 'attr.json');
    writeFileSync(
      path,
      JSON.stringify([
        {
          spanId: 'a',
          startTime: 0,
          endTime: 1,
          status: 'ok',
          attributes: { nested: { deep: true } },
          events: [{ name: 'x', ts: 'not-a-number' }],
        },
      ]),
    );
    const result = readTrace(path);
    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error('expected error');
    }
    expect(result.error).toContain('attributes.nested must be a string, number or boolean');
    expect(result.error).toContain('events[0]');
  });
});

describe('readTraceDir', () => {
  test('reads every json trace, sorted, skipping the manifest', () => {
    const dir = tempDir();
    const body = JSON.stringify([
      {
        traceId: 't',
        spanId: 'a',
        parentSpanId: null,
        name: 'run',
        kind: 'internal',
        startTime: 0,
        endTime: 1,
        status: 'ok',
        attributes: {},
        events: [],
      },
    ]);
    writeFileSync(join(dir, 'trace-002.json'), body);
    writeFileSync(join(dir, 'trace-001.json'), body);
    writeFileSync(join(dir, 'ground-truth.json'), JSON.stringify({ traces: [] }));
    writeFileSync(join(dir, 'notes.txt'), 'not a trace');
    const result = readTraceDir(dir);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      throw new Error(result.error);
    }
    expect(result.value.length).toBe(2);
    expect(result.value[0]?.path.endsWith('trace-001.json')).toBe(true);
  });

  test('aggregates problems from every bad file', () => {
    const dir = tempDir();
    writeFileSync(join(dir, 'a.json'), '[{}]');
    writeFileSync(join(dir, 'b.json'), 'not json at all');
    const result = readTraceDir(dir);
    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error('expected error');
    }
    expect(result.error).toContain('a.json');
    expect(result.error).toContain('b.json');
  });

  test('missing directory is an error', () => {
    const result = readTraceDir(join(tempDir(), 'missing'));
    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error('expected error');
    }
    expect(result.error).toContain('cannot read directory');
  });
});
