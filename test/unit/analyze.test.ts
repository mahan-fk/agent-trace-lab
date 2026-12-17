import { describe, expect, test } from 'bun:test';

import {
  criticalPath,
  duplicatedWork,
  isRetrySpan,
  retryAmplification,
  selfTime,
  spanDuration,
} from '../../src/core/analyze';
import { graphOf, makeSpan } from '../helpers';

describe('spanDuration', () => {
  test('closed span duration is endTime minus startTime', () => {
    expect(spanDuration(makeSpan('a', 100, 260))).toBe(160);
  });

  test('open spans contribute zero duration', () => {
    expect(spanDuration(makeSpan('a', 100, null))).toBe(0);
  });

  test('endTime before startTime is clamped to zero', () => {
    expect(spanDuration(makeSpan('a', 100, 40))).toBe(0);
  });
});

describe('criticalPath', () => {
  test('linear chain: summed self time equals the root duration', () => {
    const g = graphOf([
      makeSpan('a', 0, 100),
      makeSpan('b', 10, 60, { parentSpanId: 'a' }),
      makeSpan('c', 20, 50, { parentSpanId: 'b' }),
    ]);
    expect(selfTime(g, 'a')).toBe(50);
    expect(selfTime(g, 'b')).toBe(20);
    expect(selfTime(g, 'c')).toBe(30);
    const path = criticalPath(g);
    expect(path.pathSpanIds).toEqual(['a', 'b', 'c']);
    expect(path.pathMs).toBe(100);
  });

  test('follows the branch with the heavier self time', () => {
    const g = graphOf([
      makeSpan('a', 0, 100),
      makeSpan('x', 10, 50, { parentSpanId: 'a' }),
      makeSpan('y', 50, 100, { parentSpanId: 'a' }),
    ]);
    const path = criticalPath(g);
    expect(path.pathSpanIds).toEqual(['a', 'y']);
    expect(path.pathMs).toBe(60);
  });

  test('orphan subtrees act as path starts', () => {
    const g = graphOf([makeSpan('a', 0, 10), makeSpan('o', 100, 200, { parentSpanId: 'ghost' })]);
    const path = criticalPath(g);
    expect(path.pathSpanIds).toEqual(['o']);
    expect(path.pathMs).toBe(100);
  });

  test('open leaf contributes zero and does not distort the path', () => {
    const g = graphOf([makeSpan('a', 0, 100), makeSpan('open', 10, null, { parentSpanId: 'a' })]);
    const path = criticalPath(g);
    expect(path.pathSpanIds).toEqual(['a', 'open']);
    expect(path.pathMs).toBe(100);
  });

  test('all zero-duration spans yield a zero path', () => {
    const g = graphOf([makeSpan('a', 5, 5), makeSpan('b', 5, 5, { parentSpanId: 'a' })]);
    const path = criticalPath(g);
    expect(path.pathMs).toBe(0);
    expect(path.pathSpanIds).toEqual(['a', 'b']);
  });
});

describe('retryAmplification', () => {
  test('retry signal via name, event, or retry.attempt attribute', () => {
    expect(isRetrySpan(makeSpan('a', 0, 1, { name: 'fetch with retry' }))).toBe(true);
    expect(isRetrySpan(makeSpan('a', 0, 1, { name: 'RETRY policy step' }))).toBe(true);
    expect(isRetrySpan(makeSpan('a', 0, 1, { events: [{ name: 'retry', ts: 0 }] }))).toBe(true);
    expect(isRetrySpan(makeSpan('a', 0, 1, { attributes: { 'retry.attempt': 2 } }))).toBe(true);
    expect(isRetrySpan(makeSpan('a', 0, 1, { name: 'tool.fetch' }))).toBe(false);
    expect(isRetrySpan(makeSpan('a', 0, 1, { attributes: { 'tool.kind': 'http' } }))).toBe(false);
  });

  test('amplification is retries per distinct logical operation', () => {
    const g = graphOf([
      makeSpan('run', 0, 100),
      makeSpan('f1', 10, 20, {
        parentSpanId: 'run',
        name: 'tool.fetch',
        attributes: { 'retry.attempt': 1 },
      }),
      makeSpan('f2', 20, 30, {
        parentSpanId: 'run',
        name: 'tool.fetch',
        attributes: { 'retry.attempt': 2 },
      }),
      makeSpan('save', 30, 40, { parentSpanId: 'run', name: 'tool.write' }),
      makeSpan('load', 40, 50, { parentSpanId: 'run', name: 'memory.load' }),
    ]);
    const report = retryAmplification(g);
    expect(report.retrySpanIds).toEqual(['f1', 'f2']);
    expect(report.logicalOps).toBe(4);
    expect(report.amplification).toBe(0.5);
  });

  test('no retries and empty graphs are handled', () => {
    const empty = retryAmplification(graphOf([]));
    expect(empty.logicalOps).toBe(0);
    expect(empty.amplification).toBe(0);
    const plain = retryAmplification(
      graphOf([makeSpan('a', 0, 10), makeSpan('b', 0, 5, { parentSpanId: 'a' })]),
    );
    expect(plain.retrySpanIds).toEqual([]);
    expect(plain.amplification).toBe(0);
  });
});

describe('duplicatedWork', () => {
  test('groups spans sharing parent and name', () => {
    const g = graphOf([
      makeSpan('r', 0, 100),
      makeSpan('p', 5, 95, { parentSpanId: 'r' }),
      makeSpan('x1', 10, 30, { parentSpanId: 'p', name: 'dup' }),
      makeSpan('x2', 40, 60, { parentSpanId: 'p', name: 'dup' }),
      makeSpan('other', 70, 90, { parentSpanId: 'p', name: 'uniq' }),
    ]);
    const groups = duplicatedWork(g);
    expect(groups.length).toBe(1);
    expect(groups[0]?.name).toBe('dup');
    expect(groups[0]?.parentSpanId).toBe('p');
    expect(groups[0]?.spanIds).toEqual(['x1', 'x2']);
  });

  test('same name under different parents is not duplicated work', () => {
    const g = graphOf([
      makeSpan('r', 0, 100),
      makeSpan('p1', 5, 50, { parentSpanId: 'r', name: 'plan-a' }),
      makeSpan('p2', 55, 95, { parentSpanId: 'r', name: 'plan-b' }),
      makeSpan('x1', 10, 20, { parentSpanId: 'p1', name: 'dup' }),
      makeSpan('x2', 60, 70, { parentSpanId: 'p2', name: 'dup' }),
    ]);
    expect(duplicatedWork(g)).toEqual([]);
  });

  test('roots sharing a name also group (null parent)', () => {
    const g = graphOf([
      makeSpan('a', 0, 10, { name: 'run' }),
      makeSpan('b', 5, 15, { name: 'run' }),
    ]);
    const groups = duplicatedWork(g);
    expect(groups.length).toBe(1);
    expect(groups[0]?.parentSpanId).toBeNull();
  });
});
