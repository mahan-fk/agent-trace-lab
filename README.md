# agent-trace-lab

Offline forensic analyzer for OTel-compatible JSON agent traces. You feed it the spans an
agent run produced (a JSON array), and it answers the questions that come up after a bad
run: where did the failure start, how far did it spread, how much latency did each chain of
spans burn, and how much work did retries duplicate.

Everything runs locally. No network calls, no telemetry, no semantic-convention registry
lookups. Attribution keys on span structure only: ids, parent links, statuses, and timing.

## Why

When an agent run fails, the trace usually contains a dozen error-status spans. The
outermost ones (agent.run, model.chat) are almost never the culprit: a tool failed, the
error bubbled up, and every ancestor got marked as failed too. A raw list of error spans
answers nothing. Worse, exports get truncated, so some spans never closed and some lost
their parents entirely.

This tool separates those cases structurally:

- **Origins** are error spans with no error-status descendant. Children close before
  parents, so the deepest error in a chain is the first failure in causal order. That is
  the span to look at.
- **Propagated** errors are error spans whose subtree contains a deeper error: their
  failure bubbled up from an origin below. They are blast radius, not cause.
- **Cancelled** spans were abandoned mid-flight (for example, tools under a model call
  that failed). They are reported separately so they are not mistaken for failures.
- **Uncertainty** collects what cannot be attributed with confidence: errors inside
  orphan subtrees (parent context lost in the export), error spans that never closed,
  and errors with multiple failing child branches.

Alongside attribution you get the **critical path** (the root-to-leaf chain maximizing
summed self time, i.e. where the wall clock actually went), **retry amplification**
(retry spans per distinct logical operation), and **duplicated work** (spans sharing
parent and name).

## Install

Requires [bun](https://bun.sh) 1.3.14 or newer.

```bash
bun install
bun run fixtures        # regenerate fixtures/corpus (deterministic, byte-identical)
```

## Quickstart

Analyze one trace from the committed corpus:

```bash
bun run cli analyze fixtures/corpus/trace-001.json
```

```text
trace 18464311acfe22bf971b67c8ca69b970 | 19 spans, 0 open, 0 orphaned
origins: 0
propagated: 0
cancelled: 0
uncertainty: 0
critical path: 1546 ms over 5 spans
retry amplification: 0.00x (0 retries / 17 logical ops)
duplicated work: 1 groups, 3 redundant spans
```

A failing trace names the origin (here a tool failure that bubbled up through five
ancestors):

```bash
bun run cli analyze fixtures/corpus/trace-026.json
```

```text
trace 519b46a8cedfc2b5f9857a83665448eb | 24 spans, 0 open, 0 orphaned
origins: 1
  - 0000000050000008 tool.invoke [error]
propagated: 5
  - 0000000050000001 agent.run [error]
  - 0000000050000002 tool.fetch [error]
  - 0000000050000003 guard.check [error]
  - 0000000050000004 guard.check [error]
  - 0000000050000007 guard.check [error]
cancelled: 0
uncertainty: 0
critical path: 1837 ms over 6 spans
retry amplification: 0.00x (0 retries / 21 logical ops)
duplicated work: 3 groups, 6 redundant spans
```

A model error that cancelled its tools shows both blast radius kinds:

```bash
bun run cli analyze fixtures/corpus/trace-047.json
```

```text
trace 5bda230ef39e2fd8c65c828d59a06c5a | 24 spans, 0 open, 0 orphaned
origins: 1
  - 0000000050000002 model.chat [error]
propagated: 1
  - 0000000050000001 agent.run [error]
cancelled: 4
  - 0000000050000003 tool.write [cancelled]
  - 0000000050000004 tool.write [cancelled]
  - 0000000050000005 tool.search [cancelled]
  - 0000000050000006 tool.search [cancelled]
uncertainty: 0
critical path: 1613 ms over 5 spans
retry amplification: 0.00x (0 retries / 21 logical ops)
duplicated work: 3 groups, 6 redundant spans
```

Compare the analyzer against all 100 ground-truth traces:

```bash
bun run cli corpus
```

```text
trace-001.json ok (clean)
... 98 more ok lines ...
trace-100.json ok (multi-branch)
corpus: 100/100 match
```

The corpus command exits 0 on a full match and 1 with itemized misses otherwise, so it
works as a regression gate in scripts.

## Verified numbers

From a full verification run on this repository (bun 1.3.14, Linux):

| Check | Result |
| --- | --- |
| Tests (bun test) | 79 pass, 0 fail, 0 skip |
| Coverage on src/ | 96.4% lines, 100.0% funcs |
| Corpus acceptance | CLI 100/100 match against ground truth |
| Determinism | two independent generator runs byte-identical (101 files) |
| Bench io | median 3.077 ms, p95 5.258 ms (100 traces) |
| Bench reconstruct | median 1.344 ms, p95 2.064 ms |
| Bench attribute | median 0.865 ms, p95 1.237 ms |
| Bench criticalPath | median 1.000 ms, p95 1.450 ms |
| Release gate | GATE PASSED, all checks green |

Coverage is measured by `bun test --coverage` with an lcov reporter; the only exemption is
`src/cli/index.ts`, a four-line argv bridge that only runs as a spawned process and is
covered by the CLI subprocess tests and the corpus acceptance check. Bench numbers are
medians over 30 runs (3 warmups) across the 100-trace corpus; they vary by machine.

The corpus itself: 100 traces, 2202 spans, 91 origins, 109 propagated errors, 46 cancelled
spans, 12 orphans, 25 open spans across seven scenario categories.

## Repo layout

```text
src/core/types.ts        span model, graph types, Result<T>
src/core/reconstruct.ts  buildTraceGraph: sort, duplicates, cycles, orphans, depths
src/core/analyze.ts      criticalPath, retryAmplification, duplicatedWork, selfTime
src/core/attribute.ts    attributeFailure: origins, propagated, cancelled, uncertainty
src/adapters/trace-io.ts readTrace / readTraceDir with all-problem validation
src/cli/                 commander wiring plus analyze and corpus commands
fixtures/generate.ts     deterministic corpus generator (mulberry32, seed 20261216)
fixtures/corpus/         100 traces + ground-truth.json (committed, regenerable)
test/unit/               hand-built span shapes for every rule
test/integration/        corpus match, CLI exit codes, generator determinism
test/adversarial/        fast-check invariants plus hostile inputs
bench/bench.ts           timings over the corpus, writes results.json/.csv
bench/chart.ts           zero-dependency 760x520 SVG chart
scripts/gate.ts          release gate (self-contained)
.github/workflows/ci.yml verify workflow (ubuntu + macos matrix)
```

## Scripts

| Command | What it does |
| --- | --- |
| `bun test` | run the 79-test suite |
| `bun run lint` | biome check (2-space, single quotes, width 100) |
| `bun run types` | tsc --noEmit under strict settings |
| `bun run gate` | full release gate: lint, types, tests, coverage, corpus, chart, hygiene |
| `bun run bench` | benchmark io/reconstruct/attribute/criticalPath, 30 runs each |
| `bun run chart` | render bench/chart.svg (waterfall + latency bars) |
| `bun run fixtures` | regenerate the corpus deterministically |
| `bun run cli -- analyze <file>` | analyze one trace (also `bun run cli analyze <file>`) |

## Exit codes

- 0: success, or help/version output
- 1: analysis failure (unreadable or invalid trace, corpus mismatch)
- 2: usage error (unknown command or option, missing argument)

Further reading: `docs/architecture.md` for the pipeline, `DECISIONS.md` for the design
calls (deepest-error attribution, structure-keyed analysis, offline by design),
`BENCHMARKS.md` for the measurement method, and `LIMITATIONS.md` for what this tool
deliberately does not do.
