# agent-trace-lab

> Offline forensics for OTel-compatible agent traces: origin vs propagated failures, critical path, retry amplification.

Where an error appears is not where it began. When an agent run fails, the trace usually contains a dozen error-status spans; the outermost ones (`agent.run`, `model.chat`) are almost never the culprit. agent-trace-lab is an offline forensic analyzer for OTel-compatible JSON agent traces: it reconstructs the span graph from out-of-order spans (with orphan, open-span, and cycle handling), computes critical-path latency from self time, measures retry amplification, and attributes failures to ORIGINATING spans, distinguishing them from downstream PROPAGATED errors and CANCELLED spans — with explicit uncertainty flags when the data cannot decide.

It runs as a CLI and as a TypeScript library. Everything runs locally: no network calls, no telemetry, no semantic-convention registry lookups. Attribution keys on span structure only — ids, parent links, statuses, and timing.

## Example

```bash
bun install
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

Twenty-four spans, six of them error-status — and one `tool.invoke` span caused it all. The other five failures are blast radius: the error bubbled up through the ancestor chain.

## Install

Install from source. Requires [bun](https://bun.sh) 1.3.14 or newer.

```bash
git clone https://github.com/mahan-fk/agent-trace-lab
cd agent-trace-lab
bun install
bun run fixtures        # regenerate fixtures/corpus (deterministic, byte-identical)
```

There is no npm package yet; the `agent-trace-lab` bin is wired in `package.json` for local use (`bun src/cli/index.ts`).

## Quick start

A clean trace from the committed corpus (0 failures, but critical path and duplicated work still apply):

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

A model error that cancelled its in-flight tools shows both blast-radius kinds:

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
corpus: fixtures/corpus (100 traces)
trace-001.json ok (clean)
... 98 more ok lines ...
trace-100.json ok (multi-branch)
corpus: 100/100 match
```

The corpus command exits 0 on a full match and 1 with itemized misses otherwise, so it works as a regression gate in scripts.

## How attribution works

When an agent run fails, a raw list of error spans answers nothing. Worse, exports get truncated, so some spans never closed and some lost their parents entirely. This tool separates the cases structurally:

- **Origins** are error spans with no error-status descendant. Children close before parents, so the deepest error in a chain is the first failure in causal order. That is the span to look at.
- **Propagated** errors are error spans whose subtree contains a deeper error: their failure bubbled up from an origin below. They are blast radius, not cause.
- **Cancelled** spans were abandoned mid-flight (for example, tools under a model call that failed). They are reported separately so they are not mistaken for failures.
- **Uncertainty** collects what cannot be attributed with confidence: errors inside orphan subtrees (parent context lost in the export), error spans that never closed, and errors with multiple failing child branches.

Alongside attribution you get the **critical path** (the root-to-leaf chain maximizing summed self time, i.e. where the wall clock actually went), **retry amplification** (retry spans per distinct logical operation), and **duplicated work** (spans sharing parent and name).

## Features

- **Out-of-order graph reconstruction** — spans are sorted by start time; arrival order is irrelevant. Duplicate spanIds and parent cycles are rejected; orphans become subtree heads; open spans are counted; a 5000-deep chain is handled iteratively, without recursion.
- **Three-way failure attribution** — 91 origins, 109 propagated errors, and 46 cancelled spans identified across the 100-trace corpus, matching construction-intent ground truth 100/100.
- **Explicit uncertainty** — three flags (`orphan-error`, `open-error`, `multi-origin`) instead of a forced guess.
- **Critical path by self time** — computed bottom-up in depth order; the committed bench run has criticalPath at 0.92 ms for the full 100-trace corpus, under ten microseconds per trace (see [Verified numbers](#verified-numbers)).
- **Retry amplification and duplicated work** — keyed on `(parentSpanId, name)`, the structural definition of a logical operation.
- **Deterministic, regenerable corpus** — seed 20261216; two generator runs are byte-identical across all 101 files.
- **Release gate** — lint, types, 79 tests, coverage floors, 100/100 corpus match, bench artifact validity, and a hygiene scan in one command.

## Pipeline

```mermaid
flowchart LR
    A[trace JSON file\nbare array or { spans }] -->|readTrace / parseSpans\nall-problem validation| B[Span list]
    B -->|buildTraceGraph\nsort, parent links, cycles,\norphans, depths| C[TraceGraph]
    C -->|attributeFailure| D[origins / propagated /\ncancelled / uncertainty]
    C -->|criticalPath| E[root-to-leaf path\nmaximizing self time]
    C -->|retryAmplification + duplicatedWork| F[(parentSpanId, name)\ngroup counts]
    D & E & F --> G[forensic summary\nexit 0 / 1 / 2]
```

Every stage consumes and produces plain values; anything that can fail returns `Result<T>` instead of throwing. See [docs/architecture.md](docs/architecture.md) for the full stage-by-stage description.

## CLI reference

Captured from `bun src/cli/index.ts --help` (v0.1.0):

```text
Usage: agent-trace-lab [options] [command]

Offline forensic analyzer for OTel-compatible JSON agent traces

Options:
  -V, --version        output the version number
  -h, --help           display help for command

Commands:
  analyze <traceJson>  analyze a single trace JSON file and print a forensic
                       summary
  corpus [options]     compare analyzer output against the ground-truth corpus
  help [command]       display help for command
```

`corpus` takes `--dir <directory>` (default `fixtures/corpus`).

Exit codes:

- 0: success, or help/version output
- 1: analysis failure (unreadable or invalid trace, corpus mismatch)
- 2: usage error (unknown command or option, missing argument)

## Library

There is no `exports` map yet; import from the source files with bun or a bundler that resolves TS. The pipeline functions are pure `TraceGraph in, values out`:

| Module | Exports |
| --- | --- |
| `src/core/types.ts` | `Span`, `SpanEvent`, `SpanStatus`, `AttributeValue`, `SpanNode`, `TraceGraph`, `CriticalPath`, `RetryReport`, `DuplicatedWorkGroup`, `UncertaintyKind`, `UncertaintyEntry`, `FailureReport`, `Result<T>`, `ok<T>()`, `err<T>()` |
| `src/core/reconstruct.ts` | `buildTraceGraph(spans: Span[]): Result<TraceGraph>`, `nodeOf(graph, spanId): SpanNode`, `byDepthDesc(graph): string[]` |
| `src/core/analyze.ts` | `spanDuration(span)`, `selfTime(graph, spanId)`, `criticalPath(graph): CriticalPath`, `isRetrySpan(span)`, `retryAmplification(graph): RetryReport`, `duplicatedWork(graph): DuplicatedWorkGroup[]` |
| `src/core/attribute.ts` | `attributeFailure(graph): FailureReport` |
| `src/adapters/trace-io.ts` | `TraceFile`, `parseSpans(text): Result<Span[]>`, `readTrace(path): Result<Span[]>`, `readTraceDir(dir): Result<TraceFile[]>` |
| `src/cli/cli.ts` | `runCli(argv: string[]): Promise<number>` |
| `src/cli/analyze.ts` | `runAnalyze(traceJson: string, sink?): number` |
| `src/cli/corpus.ts` | `runCorpus(dir: string, sink?): number` |

```ts
import { readTrace } from './src/adapters/trace-io';
import { buildTraceGraph } from './src/core/reconstruct';
import { criticalPath } from './src/core/analyze';
import { attributeFailure } from './src/core/attribute';

const spans = readTrace('fixtures/corpus/trace-026.json');
if (!spans.ok) throw new Error(spans.error);
const graph = buildTraceGraph(spans.value);
if (!graph.ok) throw new Error(graph.error);
const report = attributeFailure(graph.value);
const path = criticalPath(graph.value);
console.log(`origins: ${report.origins.join(', ')}`);
console.log(`propagated: ${report.propagated.length}`);
console.log(`critical path: ${path.pathMs} ms over ${path.pathSpanIds.length} spans`);
```

```text
origins: 0000000050000008
propagated: 5
critical path: 1837 ms over 6 spans
```

The CLI command handlers take an output sink (defaulting to `console.log`) so they are testable in process; `src/cli/index.ts` is only the argv bridge.

## Comparison

The studied landscape (Phoenix, Langfuse, LangSmith, W&B Weave, OpenLLMetry) covers dashboards, datasets, experiments, and ingestion. In the pages opened, none document offline, programmatic origin/propagated/cancelled attribution, retry amplification, or critical-path computation. That absence is stated as "not found in the searches performed (Dec 2026)", not as an absolute.

| Tool | What it is (fairly) | Where this project differs |
| --- | --- | --- |
| [Arize Phoenix](https://github.com/Arize-ai/phoenix) | LLM observability with trace UI, evals, and datasets | Phoenix is an interactive tracing/eval platform; this is a CLI/library forensic pass over JSON files |
| [Langfuse](https://langfuse.com/docs) | open-source LLM engineering platform: traces, prompts, evals | Ingestion-first platform; no documented offline programmatic origin/propagated/cancelled attribution in the pages opened |
| [LangSmith](https://docs.smith.langchain.com/) | LangChain's tracing/eval platform; its "Engine" claims automated root-cause diagnosis with no published algorithm | This tool's attribution rule is published, structural, and testable against ground truth |
| [W&B Weave](https://weave-docs.wandb.ai/) | tracing and evaluation for LLM apps within W&B | Same distinction: dataset/eval workflow, not a standalone offline forensic analyzer |
| [OpenLLMetry](https://github.com/traceloop/openllmetry) | OTel instrumentation for LLM frameworks | A producer of traces, not an analyzer of them; complements this tool |
| [OTel spanmetrics connector](https://opentelemetry.io/docs/collector/building/connector/) | derives RED metrics from spans | Metrics-only; no failure attribution or critical path |

Closest academic precedent: [CRISP (USENIX ATC '22)](https://www.usenix.org/conference/atc22/presentation/xie) computes critical paths from microservice RPC traces at Uber scale. This project brings critical-path computation to agent traces and adds origin/propagated/cancelled attribution, which CRISP does not address.

## Verified numbers

Full verification run on this repository, 2026-12-18 (bun 1.3.14, Linux; outputs captured from a real run):

| Check | Result |
| --- | --- |
| Tests (`bun test`) | 79 pass, 0 fail, 0 skip, 8 files (the `expect()` count varies a few calls between runs) |
| Coverage on `src/` | 96.4% lines, 100.0% funcs |
| Corpus acceptance | CLI 100/100 match against ground truth |
| Determinism | two independent generator runs byte-identical (101 files) |
| Bench io | median 3.047 ms, p95 5.046 ms (100 traces) |
| Bench reconstruct | median 1.181 ms, p95 3.348 ms |
| Bench attribute | median 0.837 ms, p95 1.241 ms |
| Bench criticalPath | median 0.920 ms, p95 1.464 ms |
| Release gate | GATE PASSED, all checks green |

Bench medians vary run to run and machine to machine; [BENCHMARKS.md](BENCHMARKS.md) records its run at io 3.077 / reconstruct 1.344 / attribute 0.865 / criticalPath 1.000 ms medians on the same environment. Treat cross-machine comparisons as indicative only.

Coverage is measured by `bun test --coverage` with an lcov reporter; the only exemption is `src/cli/index.ts`, a four-line argv bridge that only runs as a spawned process and is covered by the CLI subprocess tests and the corpus acceptance check.

The corpus itself: 100 traces, 2202 spans, 91 origins, 109 propagated errors, 46 cancelled spans, 12 orphans, 25 open spans across seven scenario categories (clean 25, tool-failure 20, model-error 15, retry-storm 10, orphan-error 10, partial-open 10, multi-branch 10).

<details>
<summary>Per-file coverage table (release gate output)</summary>

```text
file                                 funcs    lines  status
src/adapters/trace-io.ts            100.0%    98.7%
src/cli/analyze.ts                  100.0%    90.7%
src/cli/cli.ts                      100.0%    97.1%
src/cli/corpus.ts                   100.0%    88.3%
src/cli/index.ts                      0.0%     0.0%  exempt
src/core/analyze.ts                 100.0%    98.1%
src/core/attribute.ts               100.0%   100.0%
src/core/reconstruct.ts             100.0%    99.0%
src/core/types.ts                   100.0%   100.0%
src/ total                          100.0%    96.4%
```

</details>

## Benchmark methodology

One "run" of an operation applies it to the whole 100-trace corpus: io re-reads all 100 files from disk, reconstruct builds all 100 graphs, attribute and criticalPath process 100 pre-built graphs. Timings use `process.hrtime.bigint()` around each run. Three warmups are discarded; the 30 measured runs are sorted and percentiles use the nearest-rank method (p50 median, p95 as the value at rank ceil(0.95 n)). `bench/results.json` and `bench/results.csv` are written without dates so successive runs diff cleanly, and the environment block records the bun version and platform next to the numbers. Environment: bun 1.3.14 on Linux. Reproduce with `bun run bench`, `bun run chart`, `bun run gate`. Full write-up in [BENCHMARKS.md](BENCHMARKS.md).

## Testing strategy

Three layers, in `test/`:

- **Unit** (`test/unit/`): hand-built span shapes for every rule — reconstruction edge cases, attribution buckets, analysis math, io validation.
- **Integration** (`test/integration/`): the 100/100 corpus match through the real CLI, CLI exit codes (help/version 0, usage 2), and generator determinism verified by hashing two independent runs.
- **Adversarial** (`test/adversarial/`): fast-check property tests (span count preserved, determinism, attribution partition — every error span is an origin or propagated, never both, never neither) plus hostile inputs: empty input, all-orphans, self-parent, duplicate ids, NaN times, zero durations, a 5000-deep chain.

The corpus ground truth is recorded from construction intent in the generator (`fixtures/generate.ts`, mulberry32 PRNG, seed 20261216), without importing the analyzer, so the acceptance check compares the analyzer against independently recorded construction intent rather than testing code against itself. Development bugs this caught are recorded in [FAILURES.md](FAILURES.md).

## What this does not do

- It does not fix, replay, or rerun the failed run — it reads a JSON file and reports.
- It does not interpret attribute names as OpenTelemetry semantic conventions. The only attribute key it reads is `retry.attempt`, as one of three structural retry signals. Vendor convention changes cannot silently change attribution.
- It does not join multiple traceIds in one file (one graph per file), correct clock skew, or resolve uncertainty by picking a single culprit.
- It does not send anything anywhere, store anything, or depend on a server. No network access at any point.

## Limitations

- **Synthetic ground truth.** The 100-trace corpus models realistic shapes (bubbled-up tool failures, model errors with cancelled tools, retry storms, truncated exports), but it is generated, not harvested from production. 100% attribution on the synthetic corpus is not production accuracy; synthetic distributions may not match production pathologies. Real traces will contain mess the corpus does not: attribute soup, mixed exporters, and ids in formats the validator may reject.
- **OpenTelemetry gaps.** The OTel span status enum (Unset/Ok/Error) has no notion of originating vs propagated failure and no cancellation status ([spec](https://opentelemetry.io/docs/concepts/signals/traces/#span-status)); exception events are not guaranteed to accompany Error status ([opentelemetry.io #4823](https://github.com/open-telemetry/opentelemetry.io/issues/4823)); and the GenAI semantic conventions are still [Status: Development](https://opentelemetry.io/docs/specs/semconv/gen-ai/). Structure-keyed analysis is the response to all three, but it means `status: "cancelled"` is this tool's model, not an OTel standard value.
- **Instrumentation quality dependency.** If spans are dropped, attribution degrades honestly: orphan errors still count as origins, but their orphan heads are flagged uncertain because attribution without context is a guess. Broken trace trees from dropped spans are a documented real failure mode ([microsoft/agent-framework #5577](https://github.com/microsoft/agent-framework/issues/5577)).

Full list, including negative self time and machine-relative benchmarks, in [LIMITATIONS.md](LIMITATIONS.md).

## Status

v0.1.0, pre-release, no external users. The core pipeline is stable and gated; the library surface (module paths, no `exports` map yet) may still change before a 1.0. Install is from source only.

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

## Contributing

Run `bun run gate` before pushing; it is the same authority CI uses (`.github/workflows/ci.yml`, ubuntu and macos matrix). Keep the corpus deterministic: regenerate with `bun run fixtures` and confirm the tree is unchanged. New analysis rules need unit shapes, corpus coverage, and an entry in the ground-truth manifest if they change attribution. Follow the existing style: Result values over throws, no recursion in core code, structure-keyed logic only. Design rationale lives in [DECISIONS.md](DECISIONS.md).

## License

[MIT](LICENSE) — see the LICENSE file. Copyright (c) 2026 Mahan.

## References

- OpenTelemetry — [Span](https://opentelemetry.io/docs/concepts/signals/traces/#span-status) status model (Unset/Ok/Error)
- opentelemetry.io issue [#4823](https://github.com/open-telemetry/opentelemetry.io/issues/4823) — exception events not guaranteed with Error status
- microsoft/agent-framework issue [#5577](https://github.com/microsoft/agent-framework/issues/5577) — broken trace trees from dropped spans
- GenAI semantic conventions, [Status: Development](https://opentelemetry.io/docs/specs/semconv/gen-ai/)
- CRISP: Critical Path Analysis of Large-Scale Microservice Architectures, [USENIX ATC '22](https://www.usenix.org/conference/atc22/presentation/xie)
- Internal records: [DECISIONS.md](DECISIONS.md), [LIMITATIONS.md](LIMITATIONS.md), [FAILURES.md](FAILURES.md), [BENCHMARKS.md](BENCHMARKS.md), [SECURITY.md](SECURITY.md), [CHANGELOG.md](CHANGELOG.md), [docs/architecture.md](docs/architecture.md)
