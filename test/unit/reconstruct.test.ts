import { describe, expect, test } from 'bun:test';

import { buildTraceGraph } from '../../src/core/reconstruct';
import { graphOf, makeSpan } from '../helpers';

describe('buildTraceGraph', () => {
  test('empty input yields an empty graph', () => {
    const result = buildTraceGraph([]);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      throw new Error(result.error);
    }
    expect(result.value.nodes).toEqual({});
    expect(result.value.order).toEqual([]);
    expect(result.value.roots).toEqual([]);
    expect(result.value.orphans).toEqual([]);
    expect(result.value.openSpans).toEqual([]);
    expect(result.value.depth).toBe(0);
  });

  test('out-of-order arrival is sorted by start time', () => {
    const g = graphOf([
      makeSpan('c', 30, 40, { parentSpanId: 'a' }),
      makeSpan('a', 0, 100),
      makeSpan('b', 10, 20, { parentSpanId: 'a' }),
    ]);
    expect(g.order).toEqual(['a', 'b', 'c']);
    expect(g.roots).toEqual(['a']);
  });

  test('children are listed in start-time order regardless of arrival', () => {
    const g = graphOf([
      makeSpan('a', 0, 100),
      makeSpan('c', 30, 40, { parentSpanId: 'a' }),
      makeSpan('b', 10, 20, { parentSpanId: 'a' }),
    ]);
    expect(g.nodes.a?.children).toEqual(['b', 'c']);
  });

  test('duplicate spanId is rejected with the offending id', () => {
    const result = buildTraceGraph([makeSpan('a', 0, 10), makeSpan('a', 5, 15)]);
    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error('expected error');
    }
    expect(result.error).toBe('duplicate spanId a');
  });

  test('two-span parent cycle is rejected with the cycle path', () => {
    const result = buildTraceGraph([
      makeSpan('a', 0, 10, { parentSpanId: 'b' }),
      makeSpan('b', 10, 20, { parentSpanId: 'a' }),
    ]);
    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error('expected error');
    }
    expect(result.error).toBe('parent cycle detected: a -> b -> a');
  });

  test('self-parent is reported as a cycle', () => {
    const result = buildTraceGraph([makeSpan('x', 0, 10, { parentSpanId: 'x' })]);
    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error('expected error');
    }
    expect(result.error).toBe('parent cycle detected: x -> x');
  });

  test('missing parent makes a span an orphan, not a root', () => {
    const g = graphOf([makeSpan('a', 0, 100), makeSpan('o', 10, 20, { parentSpanId: 'ghost' })]);
    expect(g.roots).toEqual(['a']);
    expect(g.orphans).toEqual(['o']);
    expect(g.nodes.o?.depth).toBe(0);
  });

  test('depth is the longest root-to-leaf chain', () => {
    const g = graphOf([
      makeSpan('a', 0, 100),
      makeSpan('b', 5, 90, { parentSpanId: 'a' }),
      makeSpan('c', 10, 80, { parentSpanId: 'b' }),
      makeSpan('d', 15, 70, { parentSpanId: 'c' }),
    ]);
    expect(g.depth).toBe(3);
    expect(g.nodes.d?.depth).toBe(3);
  });

  test('NaN startTime is rejected', () => {
    const result = buildTraceGraph([makeSpan('a', Number.NaN, 10)]);
    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error('expected error');
    }
    expect(result.error).toBe('span a: startTime must be a finite number');
  });

  test('infinite endTime is rejected', () => {
    const result = buildTraceGraph([makeSpan('a', 0, Number.POSITIVE_INFINITY)]);
    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error('expected error');
    }
    expect(result.error).toBe('span a: endTime must be null or a finite number');
  });
});
