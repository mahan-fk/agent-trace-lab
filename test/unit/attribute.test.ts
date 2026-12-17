import { describe, expect, test } from 'bun:test';

import { attributeFailure } from '../../src/core/attribute';
import { graphOf, makeSpan } from '../helpers';

describe('attributeFailure', () => {
  test('all-ok trace yields an empty report', () => {
    const g = graphOf([
      makeSpan('a', 0, 100),
      makeSpan('b', 10, 90, { parentSpanId: 'a' }),
      makeSpan('c', 20, 80, { parentSpanId: 'b' }),
    ]);
    expect(attributeFailure(g)).toEqual({
      origins: [],
      propagated: [],
      cancelled: [],
      uncertainty: [],
    });
  });

  test('lone failing leaf with ok ancestors is the only origin', () => {
    const g = graphOf([
      makeSpan('a', 0, 100),
      makeSpan('b', 10, 90, { parentSpanId: 'a' }),
      makeSpan('tool', 20, 80, { parentSpanId: 'b', status: 'error' }),
    ]);
    const report = attributeFailure(g);
    expect(report.origins).toEqual(['tool']);
    expect(report.propagated).toEqual([]);
    expect(report.cancelled).toEqual([]);
    expect(report.uncertainty).toEqual([]);
  });

  test('error chain attributes to the deepest error, the rest is propagated', () => {
    const g = graphOf([
      makeSpan('agent', 0, 100, { status: 'error' }),
      makeSpan('tool', 10, 90, { parentSpanId: 'agent', status: 'error' }),
    ]);
    const report = attributeFailure(g);
    expect(report.origins).toEqual(['tool']);
    expect(report.propagated).toEqual(['agent']);
  });

  test('three-level error chain: one origin, two propagated', () => {
    const g = graphOf([
      makeSpan('agent', 0, 100, { status: 'error' }),
      makeSpan('model', 10, 90, { parentSpanId: 'agent', status: 'error' }),
      makeSpan('tool', 20, 80, { parentSpanId: 'model', status: 'error' }),
    ]);
    const report = attributeFailure(g);
    expect(report.origins).toEqual(['tool']);
    expect(report.propagated).toEqual(['agent', 'model']);
  });

  test('independent sibling errors are both origins', () => {
    const g = graphOf([
      makeSpan('a', 0, 100),
      makeSpan('e1', 10, 50, { parentSpanId: 'a', status: 'error' }),
      makeSpan('e2', 60, 90, { parentSpanId: 'a', status: 'error' }),
    ]);
    const report = attributeFailure(g);
    expect(report.origins).toEqual(['e1', 'e2']);
    expect(report.propagated).toEqual([]);
  });

  test('model error with cancelled tools: model is the origin', () => {
    const g = graphOf([
      makeSpan('agent', 0, 100, { status: 'error' }),
      makeSpan('model', 10, 90, { parentSpanId: 'agent', status: 'error' }),
      makeSpan('t1', 20, 40, { parentSpanId: 'model', status: 'cancelled' }),
      makeSpan('t2', 50, 70, { parentSpanId: 'model', status: 'cancelled' }),
    ]);
    const report = attributeFailure(g);
    expect(report.origins).toEqual(['model']);
    expect(report.propagated).toEqual(['agent']);
    expect(report.cancelled).toEqual(['t1', 't2']);
  });

  test('orphan subtree with an error: origin plus uncertainty entry', () => {
    const g = graphOf([
      makeSpan('a', 0, 100),
      makeSpan('orphan', 110, 190, { parentSpanId: 'ghost' }),
      makeSpan('e', 120, 180, { parentSpanId: 'orphan', status: 'error' }),
    ]);
    const report = attributeFailure(g);
    expect(report.origins).toEqual(['e']);
    expect(report.uncertainty.length).toBe(1);
    expect(report.uncertainty[0]?.kind).toBe('orphan-error');
    expect(report.uncertainty[0]?.spanId).toBe('orphan');
  });

  test('orphan head that is itself an error is an origin with uncertainty', () => {
    const g = graphOf([
      makeSpan('a', 0, 100),
      makeSpan('orphan', 110, 190, { parentSpanId: 'ghost', status: 'error' }),
    ]);
    const report = attributeFailure(g);
    expect(report.origins).toEqual(['orphan']);
    expect(report.uncertainty[0]?.kind).toBe('orphan-error');
  });

  test('open error span is an origin and flagged uncertain', () => {
    const g = graphOf([
      makeSpan('a', 0, 200),
      makeSpan('e', 10, null, { parentSpanId: 'a', status: 'error' }),
    ]);
    const report = attributeFailure(g);
    expect(report.origins).toEqual(['e']);
    expect(report.uncertainty.length).toBe(1);
    expect(report.uncertainty[0]?.kind).toBe('open-error');
    expect(report.uncertainty[0]?.spanId).toBe('e');
  });

  test('error with two failing child branches is ambiguous multi-origin', () => {
    const g = graphOf([
      makeSpan('p', 0, 100, { status: 'error' }),
      makeSpan('e1', 10, 50, { parentSpanId: 'p', status: 'error' }),
      makeSpan('e2', 60, 90, { parentSpanId: 'p', status: 'error' }),
    ]);
    const report = attributeFailure(g);
    expect(report.origins).toEqual(['e1', 'e2']);
    expect(report.propagated).toEqual(['p']);
    expect(report.uncertainty.length).toBe(1);
    expect(report.uncertainty[0]?.kind).toBe('multi-origin');
    expect(report.uncertainty[0]?.spanId).toBe('p');
  });

  test('error mid-tree with ok descendants is still an origin', () => {
    const g = graphOf([
      makeSpan('a', 0, 100),
      makeSpan('e', 10, 90, { parentSpanId: 'a', status: 'error' }),
      makeSpan('fine', 20, 80, { parentSpanId: 'e' }),
    ]);
    const report = attributeFailure(g);
    expect(report.origins).toEqual(['e']);
    expect(report.propagated).toEqual([]);
  });
});
