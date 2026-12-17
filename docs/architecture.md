# Architecture

agent-trace-lab is a four-stage pipeline over one data shape. A trace is a JSON array of
spans; every stage consumes and produces plain values, and every failure is a value too.

## Data model

`src/core/types.ts` defines the span model: traceId, spanId, parentSpanId (nullable),
name, kind, startTime (ms epoch), endTime (nullable while a span is open), status
(ok/error/cancelled), string-keyed attributes, and named events with timestamps. Around
it live the graph types (TraceGraph, SpanNode) and the Result type:
`{ ok: true, value } | { ok: false, error: string }`. Anything that can fail (reading a
file, building a graph) returns a Result instead of throwing, so error handling is visible
in signatures and callers cannot forget it.

## Stage 1: io (src/adapters/trace-io.ts)

`readTrace(path)` reads one file, parses the JSON (a bare array or an object with a spans
array), and validates every span structurally: ids and names non-empty, times finite,
endTime not before startTime, status in the allowed set, attribute values primitive,
events shaped {name, ts}. It collects every problem across every span and joins them with
semicolons, so one malformed file reports all of its defects at once.
`readTraceDir(dir)` applies readTrace to every json file in sorted order, skipping
ground-truth.json (the corpus manifest), and aggregates problems the same way.

## Stage 2: reconstruction (src/core/reconstruct.ts)

`buildTraceGraph(spans)` turns the flat span list into a tree. The steps are ordered by
what would corrupt later stages: non-finite times are rejected first (they would poison
the sort), duplicate spanIds second (they would make node identity ambiguous), then the
spans are sorted by startTime so arrival order is irrelevant, parent links resolve into
children lists, and parent cycles are detected by walking parent pointers upward with a
memoized resolved set (an iterative algorithm, so a 5000-deep chain cannot overflow the
stack). Orphans are spans whose parentSpanId is set but absent; they stay in the graph as
heads of their own subtrees at depth 0. Depths come from a breadth-first pass seeded with
roots plus orphans. The graph exposes nodes, a start-time-ordered id list, roots, orphans,
openSpans, and the maximum depth.

## Stage 3: analysis (src/core/analyze.ts, src/core/attribute.ts)

The analysis functions take a TraceGraph and produce plain values.

- `criticalPath` finds the root-to-leaf path that maximizes summed self time, where self
  time is duration minus direct children durations. best[node] is computed children-first
  using depth order as a bottom-up traversal (no recursion), then the path is reconstructed
  by walking from the best start down through best children. Orphan heads act as path
  starts. Open spans contribute zero duration.
- `retryAmplification` counts retry spans (name matching retry case-insensitively, an
  event literally named retry, or a retry.attempt attribute) and divides by distinct
  (parentSpanId, name) groups, the same key that defines a logical operation.
- `duplicatedWork` groups spans by that key and reports groups larger than one.
- `attributeFailure` classifies failures. One bottom-up pass in depth order computes,
  per node, whether the subtree contains an error and how many. Error spans with no error
  descendant are origins (the deepest failure failed first); error spans with an error
  descendant are propagated (bubbled up). Cancelled spans are listed separately.
  Uncertainty entries are derived afterwards: orphan subtrees containing errors, error
  spans still open, and error spans with two or more failing child branches.

## Stage 4: CLI (src/cli/)

`src/cli/cli.ts` owns the commander wiring; commands are implemented by `runAnalyze`
and `runCorpus`, which take an output sink (defaulting to console.log) so tests can call
them in process and inspect exactly what would be printed. `src/cli/index.ts` is only the
argv bridge and runs as a spawned process in the subprocess tests. Exit codes: 0 for
success/help/version, 1 for analysis failures and corpus mismatches, 2 for usage errors.

## Fixtures, tests, bench, gate

`fixtures/generate.ts` builds the corpus from a single mulberry32 PRNG stream (seed
20261216) with a fixed category plan, records ground truth from construction intent, and
shuffles span arrival order so the corpus exercises out-of-order handling. Regeneration
is byte-identical, which the integration tests verify by hashing two independent runs.
The test suite layers unit tests (hand-built span shapes), integration tests (corpus
match, CLI exit codes, determinism), and adversarial fast-check properties (span count
preserved, determinism, attribution partition) plus hostile cases (empty input,
all-orphans, self-parent, duplicate ids, NaN times, zero durations). `bench/bench.ts`
times io, reconstruct, attribute and criticalPath over the corpus (30 runs, 3 warmups,
hrtime, nearest-rank p95) and `bench/chart.ts` renders the waterfall-plus-latency SVG.
`scripts/gate.ts` runs everything with spawnSync plus fs only and is the single release
authority.
