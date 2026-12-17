// Deterministic corpus generator for agent-trace-lab.
//
// Every trace is built from one mulberry32 PRNG stream seeded with a fixed
// constant, so re-running this script reproduces the corpus byte for byte.
// Ground truth is recorded from construction intent (which span was
// designated the origin, which ancestors were marked as bubbled-up failure,
// which tools were cancelled), independently of the analyzer under test.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

type Status = 'ok' | 'error' | 'cancelled';

type Category =
  | 'clean'
  | 'tool-failure'
  | 'model-error'
  | 'retry-storm'
  | 'orphan-error'
  | 'partial-open'
  | 'multi-branch';

interface GroundTruthEntry {
  file: string;
  category: Category;
  originSpanIds: string[];
  propagatedCount: number;
  cancelledCount: number;
  orphanCount: number;
  openCount: number;
}

interface Draft {
  spanId: string;
  name: string;
  kind: string;
  status: Status;
  open: boolean;
  orphaned: boolean;
  locked: boolean;
  depth: number;
  selfMs: number;
  gapMs: number;
  retryAttempt: number | null;
  parent: Draft | null;
  children: Draft[];
  startTime: number;
  endTime: number | null;
}

interface Ctx {
  counter: number;
}

const SEED = 20261216;
const BASE_MS = 1_736_467_200_000; // 2025-01-10T00:00:00.000Z, one trace every 2h
const TRACE_STEP_MS = 7_200_000;
const ORPHAN_PARENT = 'ffffffffffffffff';
const ROOT_NAME = 'agent.run';
const MID_NAMES = [
  'model.chat',
  'agent.plan',
  'memory.load',
  'tool.search',
  'tool.fetch',
  'tool.write',
  'tool.transform',
] as const;
const DEEP_NAMES = [
  'tool.search',
  'tool.fetch',
  'tool.write',
  'tool.transform',
  'guard.check',
  'memory.store',
] as const;
const TOOL_NAMES = ['tool.search', 'tool.fetch', 'tool.write', 'tool.transform'] as const;

const CATEGORY_PLAN: { category: Category; count: number }[] = [
  { category: 'clean', count: 25 },
  { category: 'tool-failure', count: 20 },
  { category: 'model-error', count: 15 },
  { category: 'retry-storm', count: 10 },
  { category: 'orphan-error', count: 10 },
  { category: 'partial-open', count: 10 },
  { category: 'multi-branch', count: 10 },
];

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

class Rng {
  private readonly nextFloat: () => number;

  constructor(seed: number) {
    this.nextFloat = mulberry32(seed);
  }

  int(min: number, max: number): number {
    return min + Math.floor(this.nextFloat() * (max - min + 1));
  }

  pick<T>(items: readonly T[]): T {
    return items[this.int(0, items.length - 1)] as T;
  }
}

function kindFor(name: string): string {
  return name.startsWith('tool.') || name === 'model.chat' ? 'client' : 'internal';
}

function newDraft(ctx: Ctx, rng: Rng, name: string, parent: Draft | null): Draft {
  ctx.counter += 1;
  return {
    spanId: (0x50000000 + ctx.counter).toString(16).padStart(16, '0'),
    name,
    kind: kindFor(name),
    status: 'ok',
    open: false,
    orphaned: false,
    locked: false,
    depth: parent === null ? 0 : parent.depth + 1,
    selfMs: rng.int(20, 400),
    gapMs: rng.int(5, 80),
    retryAttempt: null,
    parent,
    children: [],
    startTime: 0,
    endTime: null,
  };
}

function collectNodes(draft: Draft, out: Draft[]): void {
  out.push(draft);
  for (const child of draft.children) {
    collectNodes(child, out);
  }
}

// Random tree growth: repeatedly attach one new child under a random unlocked
// node that still has room (max arity 4, max depth). The rng draw sequence is
// a pure function of the tree built so far, keeping everything deterministic.
function growTree(ctx: Ctx, rng: Rng, forest: Draft[], budget: number, maxDepth: number): void {
  let created = 0;
  while (created < budget) {
    const pool: Draft[] = [];
    for (const node of forest) {
      collectNodes(node, pool);
    }
    const candidates = pool.filter(
      (node) => !node.locked && node.depth < maxDepth && node.children.length < 4,
    );
    if (candidates.length === 0) {
      break;
    }
    const target = rng.pick(candidates);
    const name = target.depth === 0 ? rng.pick(MID_NAMES) : rng.pick(DEEP_NAMES);
    const child = newDraft(ctx, rng, name, target);
    target.children.push(child);
    created += 1;
  }
}

// Total wall duration: own self time plus every child's lead-in gap and total.
function totalMs(draft: Draft): number {
  let total = draft.selfMs;
  for (const child of draft.children) {
    total += child.gapMs + totalMs(child);
  }
  return total;
}

// Children are laid out after the parent's own self time, in order, with each
// child's gap in front of it. The last child ends exactly when the parent
// ends, so nesting is exact and durations stay meaningful for the analyzer.
function assignTimes(draft: Draft, start: number): void {
  draft.startTime = start;
  let cursor = start + draft.selfMs;
  for (const child of draft.children) {
    cursor += child.gapMs;
    assignTimes(child, cursor);
    cursor += totalMs(child);
  }
  draft.endTime = draft.open ? null : start + totalMs(draft);
}

function leavesOf(root: Draft): Draft[] {
  const all: Draft[] = [];
  collectNodes(root, all);
  return all.filter((node) => node.children.length === 0);
}

function sortIds(ids: string[]): string[] {
  return [...ids].sort();
}

function traceIdOf(rng: Rng): string {
  const parts: string[] = [];
  for (let i = 0; i < 4; i += 1) {
    parts.push(rng.int(0, 0xffffffff).toString(16).padStart(8, '0'));
  }
  return parts.join('');
}

interface BuiltTrace {
  spans: Record<string, unknown>[];
  entry: Omit<GroundTruthEntry, 'file'>;
}

function buildTrace(
  rng: Rng,
  category: Category,
  traceIndex: number,
  total: number,
  maxDepth: number,
  positionInCategory: number,
): BuiltTrace {
  const ctx: Ctx = { counter: 0 };
  const root = newDraft(ctx, rng, ROOT_NAME, null);
  const originIds: string[] = [];
  let propagatedCount = 0;
  let cancelledCount = 0;
  let orphanCount = 0;
  let openCount = 0;

  if (category === 'model-error') {
    // Forced skeleton: agent.run -> model.chat -> k tool leaves. Growth fills
    // the rest of the tree but never touches the locked model subtree.
    const model = newDraft(ctx, rng, 'model.chat', root);
    model.locked = true;
    root.children.push(model);
    const toolCount = rng.int(2, 4);
    for (let i = 0; i < toolCount; i += 1) {
      const tool = newDraft(ctx, rng, rng.pick(TOOL_NAMES), model);
      tool.locked = true;
      model.children.push(tool);
    }
    growTree(ctx, rng, [root], total - 2 - toolCount, maxDepth);
    model.status = 'error';
    root.status = 'error';
    propagatedCount += 1;
    for (const tool of model.children) {
      tool.status = 'cancelled';
      cancelledCount += 1;
    }
    originIds.push(model.spanId);
  } else if (category === 'retry-storm') {
    // k attempts of one logical operation under an agent.plan orchestrator;
    // every other position in the category ends with a failed attempt storm.
    // The orchestrator keeps the root's growth slots free so the generic
    // tree growth still applies around the retry fan.
    const plan = newDraft(ctx, rng, 'agent.plan', root);
    root.children.push(plan);
    const attemptCount = rng.int(3, 6);
    const attempts: Draft[] = [];
    for (let i = 0; i < attemptCount; i += 1) {
      const attempt = newDraft(ctx, rng, 'tool.fetch', plan);
      attempt.locked = true;
      attempt.retryAttempt = i + 1;
      plan.children.push(attempt);
      attempts.push(attempt);
    }
    growTree(ctx, rng, [root], total - 2 - attemptCount, maxDepth);
    const failing = positionInCategory % 2 === 1;
    if (failing) {
      for (let i = 0; i < attempts.length - 1; i += 1) {
        const attempt = attempts[i];
        if (attempt === undefined) {
          continue;
        }
        attempt.status = 'error';
        originIds.push(attempt.spanId);
      }
      root.status = 'error';
      propagatedCount += 1;
    }
  } else if (category === 'multi-branch') {
    // Two to four top-level branches. Branch one gets an independent failing
    // leaf; branch two gets a forced chain whose mid span is marked error
    // (bubbled-up failure above the second origin).
    const branchCount = rng.int(2, 4);
    const branches: Draft[] = [];
    for (let i = 0; i < branchCount; i += 1) {
      const branch = newDraft(ctx, rng, rng.pick(MID_NAMES), root);
      root.children.push(branch);
      branches.push(branch);
    }
    const first = branches[0] as Draft;
    const second = branches[1] as Draft;
    const mid = newDraft(ctx, rng, rng.pick(DEEP_NAMES), second);
    const deepLeaf = newDraft(ctx, rng, rng.pick(DEEP_NAMES), mid);
    deepLeaf.locked = true;
    second.children.push(mid);
    mid.children.push(deepLeaf);
    growTree(ctx, rng, [root], total - 3 - branchCount, maxDepth);
    const e1 = leavesOf(first)[0] ?? first;
    e1.locked = true;
    e1.status = 'error';
    originIds.push(e1.spanId);
    deepLeaf.status = 'error';
    mid.status = 'error';
    propagatedCount += 1;
    originIds.push(deepLeaf.spanId);
  } else {
    growTree(ctx, rng, [root], total - 1, maxDepth);
    if (category === 'tool-failure') {
      // The deepest leaf is the origin; every ancestor is marked error as the
      // failure bubbles up to the root.
      const leaves = leavesOf(root);
      let target = leaves[0] ?? root;
      for (const leaf of leaves) {
        if (leaf.depth > target.depth) {
          target = leaf;
        }
      }
      if (!target.name.startsWith('tool.')) {
        target.name = 'tool.invoke';
        target.kind = kindFor(target.name);
      }
      target.status = 'error';
      originIds.push(target.spanId);
      let walker = target.parent;
      while (walker !== null) {
        walker.status = 'error';
        propagatedCount += 1;
        walker = walker.parent;
      }
    } else if (category === 'orphan-error') {
      // One or two leaves get re-parented onto a missing id and marked as
      // failures whose parent context was lost in the export.
      const leaves = leavesOf(root);
      const count = Math.min(rng.int(1, 2), leaves.length);
      for (let i = 0; i < count; i += 1) {
        const leaf = leaves[i] as Draft;
        leaf.orphaned = true;
        leaf.status = 'error';
        originIds.push(leaf.spanId);
        orphanCount += 1;
      }
    } else if (category === 'partial-open') {
      // One open error leaf (a failure that never closed) plus one or two
      // open ok spans (a truncated export).
      const leaves = leavesOf(root);
      const openError = leaves[0] ?? root;
      openError.status = 'error';
      openError.open = true;
      originIds.push(openError.spanId);
      const all: Draft[] = [];
      collectNodes(root, all);
      const extra = Math.min(rng.int(1, 2), all.length - 2);
      let taken = 0;
      for (const node of all) {
        if (taken >= extra) {
          break;
        }
        if (node === root || node === openError || node.open) {
          continue;
        }
        node.open = true;
        taken += 1;
      }
      openCount = 1 + taken;
    }
  }

  assignTimes(root, BASE_MS + (traceIndex - 1) * TRACE_STEP_MS);

  const traceId = traceIdOf(rng);
  const all: Draft[] = [];
  collectNodes(root, all);
  const spans: Record<string, unknown>[] = all.map((draft) => {
    const events = draft.retryAttempt === null ? [] : [{ name: 'retry', ts: draft.startTime + 1 }];
    const attributes: Record<string, string | number | boolean> = {};
    if (draft.name === ROOT_NAME) {
      attributes['agent.mode'] = 'auto';
    } else if (draft.name === 'model.chat') {
      attributes['model.name'] = 'sim-7b';
    }
    if (draft.name.startsWith('tool.')) {
      attributes['tool.kind'] = 'http';
    }
    if (draft.retryAttempt !== null) {
      attributes['retry.attempt'] = draft.retryAttempt;
    }
    return {
      traceId,
      spanId: draft.spanId,
      parentSpanId: draft.orphaned
        ? ORPHAN_PARENT
        : draft.parent === null
          ? null
          : draft.parent.spanId,
      name: draft.name,
      kind: draft.kind,
      startTime: draft.startTime,
      endTime: draft.open ? null : draft.endTime,
      status: draft.status,
      attributes,
      events,
    };
  });

  // Arrival order is shuffled so the corpus exercises out-of-order handling.
  for (let i = spans.length - 1; i > 0; i -= 1) {
    const j = rng.int(0, i);
    const tmp = spans[i] as Record<string, unknown>;
    spans[i] = spans[j] as Record<string, unknown>;
    spans[j] = tmp;
  }

  return {
    spans,
    entry: {
      category,
      originSpanIds: sortIds(originIds),
      propagatedCount,
      cancelledCount,
      orphanCount,
      openCount,
    },
  };
}

function main(): void {
  const outDir = resolve(process.argv[2] ?? 'fixtures/corpus');
  mkdirSync(outDir, { recursive: true });
  const rng = new Rng(SEED);
  const entries: GroundTruthEntry[] = [];
  const byCategory = new Map<Category, number>();
  let index = 1;
  for (const plan of CATEGORY_PLAN) {
    for (let position = 0; position < plan.count; position += 1) {
      const total = rng.int(8, 40);
      const maxDepth = rng.int(3, 5);
      const built = buildTrace(rng, plan.category, index, total, maxDepth, position);
      const file = `trace-${String(index).padStart(3, '0')}.json`;
      writeFileSync(join(outDir, file), `${JSON.stringify(built.spans, null, 2)}\n`);
      entries.push({ file, ...built.entry });
      byCategory.set(plan.category, (byCategory.get(plan.category) ?? 0) + 1);
      index += 1;
    }
  }
  const manifest = { seed: SEED, traces: entries };
  writeFileSync(join(outDir, 'ground-truth.json'), `${JSON.stringify(manifest, null, 2)}\n`);

  const summary = CATEGORY_PLAN.map(
    (plan) => `${plan.category} ${byCategory.get(plan.category) ?? 0}`,
  ).join(', ');
  console.log(`wrote ${entries.length} traces to ${outDir}`);
  console.log(summary);
}

main();
