import { describe, expect, test } from 'bun:test';
import * as fc from 'fast-check';

import { criticalPath } from '../../src/core/analyze';
import { attributeFailure } from '../../src/core/attribute';
import { buildTraceGraph } from '../../src/core/reconstruct';
import type { Span, SpanStatus } from '../../src/core/types';
import { makeSpan } from '../helpers';

interface RawItem {
  parent: number | undefined;
  ghost: boolean;
  start: number;
  dur: number;
  open: boolean;
  status: SpanStatus;
  name: string;
  retry: boolean;
}

const rawItemArb = fc.record({
  parent: fc.option(fc.nat(80), { nil: undefined }),
  ghost: fc.boolean(),
  start: fc.integer({ min: 0, max: 100_000 }),
  dur: fc.integer({ min: 0, max: 5_000 }),
  open: fc.boolean(),
  status: fc.constantFrom('ok', 'error', 'cancelled') as fc.Arbitrary<SpanStatus>,
  name: fc.constantFrom('run', 'tool.fetch', 'model.chat', 'guard.check'),
  retry: fc.boolean(),
});

const GHOST_PARENT = 'ffffffffffffffff';

// Valid mode: parents always exist (an earlier index) or are absent, so the
// graph is a forest and can never contain a cycle.
function validSpans(raw: RawItem[]): Span[] {
  return raw.map((item, i) => {
    const parentIdx = i === 0 || item.parent === undefined ? null : item.parent % i;
    return makeSpan(`s${i}`, item.start, item.open ? null : item.start + item.dur, {
      parentSpanId: item.ghost ? GHOST_PARENT : parentIdx === null ? null : `s${parentIdx}`,
      name: item.name,
      status: item.status,
      attributes: item.retry ? { 'retry.attempt': 1 } : {},
    });
  });
}

// Hostile mode: ids collide, parents point anywhere (cycles included).
function hostileSpans(raw: RawItem[]): Span[] {
  return raw.map((item, i) =>
    makeSpan(
      `s${item.parent === undefined ? i : (item.parent + i) % 4}`,
      item.start,
      item.open ? null : item.start + item.dur,
      {
        parentSpanId: item.ghost ? GHOST_PARENT : `s${i % 4}`,
        name: item.name,
        status: item.status,
        attributes: item.retry ? { 'retry.attempt': 1 } : {},
      },
    ),
  );
}

describe('fast-check graph invariants', () => {
  test('span count is preserved and parentless spans are classified', () => {
    fc.assert(
      fc.property(fc.array(rawItemArb, { maxLength: 60 }), (raw) => {
        const spans = validSpans(raw);
        const result = buildTraceGraph(spans);
        expect(result.ok).toBe(true);
        if (!result.ok) {
          return;
        }
        const g = result.value;
        expect(g.order.length).toBe(spans.length);
        expect(Object.keys(g.nodes).length).toBe(spans.length);
        const roots = spans.filter((s) => s.parentSpanId === null).length;
        const orphans = spans.filter((s) => s.parentSpanId === GHOST_PARENT).length;
        expect(g.roots.length).toBe(roots);
        expect(g.orphans.length).toBe(orphans);
        expect(g.openSpans.length).toBe(spans.filter((s) => s.endTime === null).length);
      }),
    );
  });

  test('reconstruction is deterministic', () => {
    fc.assert(
      fc.property(fc.array(rawItemArb, { maxLength: 60 }), (raw) => {
        const spans = validSpans(raw);
        expect(JSON.stringify(buildTraceGraph(spans))).toBe(JSON.stringify(buildTraceGraph(spans)));
      }),
    );
  });

  test('every error span is attributed to exactly one bucket', () => {
    fc.assert(
      fc.property(fc.array(rawItemArb, { maxLength: 60 }), (raw) => {
        const result = buildTraceGraph(validSpans(raw));
        expect(result.ok).toBe(true);
        if (!result.ok) {
          return;
        }
        const g = result.value;
        const report = attributeFailure(g);
        for (const id of g.order) {
          const span = g.nodes[id]?.span;
          if (span === undefined) {
            continue;
          }
          const inOrigins = report.origins.includes(id);
          const inPropagated = report.propagated.includes(id);
          if (span.status === 'error') {
            expect(inOrigins || inPropagated).toBe(true);
            expect(inOrigins && inPropagated).toBe(false);
          } else {
            expect(inOrigins || inPropagated).toBe(false);
          }
        }
        expect(report.cancelled.length).toBe(
          g.order.filter((id) => g.nodes[id]?.span.status === 'cancelled').length,
        );
      }),
    );
  });

  test('critical path is a connected root-to-leaf chain with a finite cost', () => {
    fc.assert(
      fc.property(fc.array(rawItemArb, { minLength: 1, maxLength: 60 }), (raw) => {
        const result = buildTraceGraph(validSpans(raw));
        expect(result.ok).toBe(true);
        if (!result.ok) {
          return;
        }
        const g = result.value;
        const path = criticalPath(g);
        expect(path.pathSpanIds.length).toBeGreaterThan(0);
        expect(Number.isFinite(path.pathMs)).toBe(true);
        const headSet = new Set([...g.roots, ...g.orphans]);
        expect(headSet.has(path.pathSpanIds[0] as string)).toBe(true);
        for (let i = 1; i < path.pathSpanIds.length; i += 1) {
          const parent = path.pathSpanIds[i - 1] as string;
          const child = path.pathSpanIds[i] as string;
          expect(g.nodes[parent]?.children.includes(child)).toBe(true);
        }
        const last = path.pathSpanIds[path.pathSpanIds.length - 1] as string;
        expect(g.nodes[last]?.children.length).toBe(0);
      }),
    );
  });

  test('hostile input never throws and always returns a Result', () => {
    fc.assert(
      fc.property(fc.array(rawItemArb, { maxLength: 40 }), (raw) => {
        const result = buildTraceGraph(hostileSpans(raw));
        expect(typeof result.ok).toBe('boolean');
        if (result.ok) {
          // Colliding ids can only succeed when they happen to be unique.
          expect(Object.keys(result.value.nodes).length).toBe(result.value.order.length);
        } else {
          expect(result.error.length).toBeGreaterThan(0);
        }
      }),
    );
  });
});

describe('hostile hand-built cases', () => {
  test('empty input is a defined empty graph', () => {
    const result = buildTraceGraph([]);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      throw new Error(result.error);
    }
    expect(result.value.order).toEqual([]);
    expect(attributeFailure(result.value).origins).toEqual([]);
    expect(criticalPath(result.value).pathMs).toBe(0);
  });

  test('a trace of only orphans is all orphans at depth 0', () => {
    const spans: Span[] = [];
    for (let i = 0; i < 10; i += 1) {
      spans.push(makeSpan(`s${i}`, i * 10, i * 10 + 5, { parentSpanId: GHOST_PARENT }));
    }
    const result = buildTraceGraph(spans);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      throw new Error(result.error);
    }
    expect(result.value.orphans.length).toBe(10);
    expect(result.value.roots.length).toBe(0);
    expect(result.value.depth).toBe(0);
  });

  test('NaN times are rejected with a defined error', () => {
    const result = buildTraceGraph([makeSpan('a', Number.NaN, 10)]);
    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error('expected error');
    }
    expect(result.error).toContain('startTime must be a finite number');
  });

  test('endTime before startTime still yields a safe graph', () => {
    const spans = [makeSpan('a', 100, 50), makeSpan('b', 60, 90, { parentSpanId: 'a' })];
    const result = buildTraceGraph(spans);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      throw new Error(result.error);
    }
    const path = criticalPath(result.value);
    expect(Number.isFinite(path.pathMs)).toBe(true);
    expect(path.pathMs).toBeGreaterThanOrEqual(0);
  });

  test('zero-duration spans produce a zero path, not a crash', () => {
    const spans = [makeSpan('a', 5, 5), makeSpan('b', 5, 5, { parentSpanId: 'a' })];
    const result = buildTraceGraph(spans);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      throw new Error(result.error);
    }
    expect(criticalPath(result.value).pathMs).toBe(0);
  });

  test('a 5000-deep chain stays stack safe', () => {
    const spans: Span[] = [];
    for (let i = 0; i < 5000; i += 1) {
      spans.push(makeSpan(`s${i}`, i, i + 1.5, { parentSpanId: i === 0 ? null : `s${i - 1}` }));
    }
    const result = buildTraceGraph(spans);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      throw new Error(result.error);
    }
    expect(result.value.depth).toBe(4999);
    const report = attributeFailure(result.value);
    expect(report.origins).toEqual([]);
    const path = criticalPath(result.value);
    expect(path.pathSpanIds.length).toBe(5000);
  });

  test('duplicate ids and cycles report defined errors', () => {
    const dup = buildTraceGraph([makeSpan('a', 0, 10), makeSpan('a', 1, 2)]);
    expect(dup.ok).toBe(false);
    if (dup.ok) {
      throw new Error('expected error');
    }
    expect(dup.error).toBe('duplicate spanId a');

    const cycle = buildTraceGraph([
      makeSpan('a', 0, 10, { parentSpanId: 'b' }),
      makeSpan('b', 1, 9, { parentSpanId: 'a' }),
    ]);
    expect(cycle.ok).toBe(false);
    if (cycle.ok) {
      throw new Error('expected error');
    }
    expect(cycle.error).toContain('parent cycle detected');
  });
});
