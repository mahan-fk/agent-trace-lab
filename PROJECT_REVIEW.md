# PROJECT_REVIEW.md — agent-trace-lab

Internal engineering review. All numbers were re-verified by executing the commands on 2026-12-18 (Bun 1.3.14, Linux); transcript at the end. The README is the public contract; this file is for the author and reviewers.

## 1. What the project is

An offline forensic analyzer for OpenTelemetry-compatible JSON agent traces. It reconstructs the span graph from out-of-order spans (orphan, open-span, and cycle handling), attributes failures to ORIGINATING spans versus downstream PROPAGATED errors versus CANCELLED spans with explicit uncertainty flags, and adds critical-path latency (self-time based), retry amplification, and duplicated-work groups. v0.1.0, pre-release, no npm package, no external users. 6 commits, tag `v0.1.0`. LICENSE file was missing at audit time and is added at packaging (MIT, per package.json).

The one-line framing: **where an error appears is not where it began.** A failed agent run shows a wall of red spans; the outermost ones are almost never the culprit, and the OTel span status enum (Unset/Ok/Error) has no notion of originating versus propagated failure. This tool answers "which span caused it" from structure alone.

## 2. Architecture

| Module | Responsibility |
| --- | --- |
| `src/core/types.ts` | span model, `TraceGraph`, `Result<T>` with `ok()`/`err()` helpers |
| `src/core/reconstruct.ts` | `buildTraceGraph`: sort by start time, reject duplicate ids and parent cycles, promote orphans to subtree heads, count open spans, compute depths iteratively |
| `src/core/analyze.ts` | `spanDuration`, `selfTime`, `criticalPath`, `isRetrySpan`, `retryAmplification`, `duplicatedWork` |
| `src/core/attribute.ts` | `attributeFailure`: origins, propagated, cancelled, uncertainty (three kinds) |
| `src/adapters/trace-io.ts` | `parseSpans`, `readTrace`, `readTraceDir` with all-problem validation |
| `src/cli/` | `runCli` (argv bridge is four lines), `runAnalyze`, `runCorpus` — command handlers take an output sink so they are testable in process |

Every stage is pure values in, values out; anything that can fail returns `Result<T>` instead of throwing. No recursion in core code (a 5000-deep span chain is handled iteratively; stack safety is a property, not a hope).

## 3. Core abstractions

- **Deepest-error attribution**: in a chain of error spans, the deepest is the origin (children close before parents, so it failed first) and its error ancestors are propagated. Classifying by "has an error ancestor" instead would invert the story exactly where it matters (the tool-failure traces would blame `agent.run`).
- **Three-way partition with an escape hatch**: every error span is an origin or a propagated span, never both, never neither; when structure cannot decide (orphan context lost, error span still open, multiple failing child branches), the span goes to uncertainty instead of being forced into a bucket.
- **Structure-keyed analysis**: only ids, parent links, statuses, times, names, and events are read; the single attribute key interpreted is `retry.attempt`, and only as one of three structural retry signals. Vendor convention changes cannot silently change attribution.
- **Ground truth from construction**: the corpus manifest records generator intent at generation time, in the generator, without importing the analyzer; the acceptance check compares two independent implementations. The generator is byte-deterministic (mulberry32, seed 20261216), so a regression is a diff, not a rerun.

## 4. Public API surface

`readTrace`, `readTraceDir`, `parseSpans` (trace-io); `buildTraceGraph`, `nodeOf`, `byDepthDesc` (reconstruct); `spanDuration`, `selfTime`, `criticalPath`, `isRetrySpan`, `retryAmplification`, `duplicatedWork` (analyze); `attributeFailure` (attribute); `runCli`, `runAnalyze`, `runCorpus` (cli). No `exports` map yet; import from module paths (a package surface is a publishing-time decision, stated in the README).

## 5. Dependencies and runtime

`commander` 15.1.0 is the only runtime dependency. Dev: biome, typescript, fast-check. Offline by design: no network calls, no telemetry, no semantic-convention registry lookups — the point is forensics on data you already have, and a forensic tool that phones home is a liability.

## 6. Execution workflow

`analyze <traceJson>`: read and validate (all problems at once), reconstruct the graph, attribute, compute critical path / retry amplification / duplicated work, print a forensic summary; exit 0 success, 1 analysis failure, 2 usage error. `corpus [--dir]` compares the analyzer against all ground-truth traces and exits 0 on a full match, so it doubles as a regression gate.

## 7. Key design decisions (full rationale in DECISIONS.md)

1. Structure-keyed, never semconv-keyed — works on traces from any SDK that emits ids, parents, statuses, times, which is the part every OTel-compatible exporter actually agrees on.
2. Deepest-error attribution with an explicit uncertainty bucket — a forced guess is worse than a flag.
3. Ground truth from construction, not from the code under test — the acceptance check compares two independent implementations; sharing code would make it circular and worthless.
4. Offline by design — hermetic CI (ubuntu + macos, 15-minute timeout) and a gate reproducible on a laptop.
5. Result pattern everywhere; iterative algorithms only in core; exit code mapping applied to the program *and* each subcommand (usage errors surface where argument validation runs).

## 8. Testing discipline

79 tests across 8 files: unit (hand-built span shapes for every rule), integration (100/100 corpus match through the real CLI, CLI exit codes, generator determinism by hashing two independent runs), adversarial (fast-check properties: span count preserved, determinism, attribution partition; hostile inputs: empty input, all-orphans, self-parent, duplicate ids, NaN times, zero durations, a 5000-deep chain). Release gate: lint, types, tests, coverage (measured 96.4% lines / 100.0% funcs against an 85% floor, with the four-line argv bridge exempted and stated), 100/100 corpus acceptance, bench artifact validity, hygiene. CI on ubuntu + macos.

## 9. Evidence inventory

| Claim | Measured | How | Environment | Deterministic | Synthetic / production |
| --- | --- | --- | --- | --- | --- |
| 79 tests, 0 fail (2,984 expect() calls, 8 files) | suite | `bun test`, 2026-12-18 | Bun 1.3.14, Linux | yes (seeded fast-check; expect count varies a few calls between runs) | n/a |
| Gate green (incl. corpus CLI 100/100) | release gate | `bun run gate`, 2026-12-18 | same | yes | n/a |
| Attribution matches ground truth 100/100: 91 origins, 109 propagated, 46 cancelled | corpus acceptance | `bun run cli corpus`, 2026-12-18 | same | yes | **synthetic corpus** (100 traces, 2,202 spans, 7 scenario categories; generated, not harvested) |
| 12 orphans, 25 open spans in the corpus | generator manifest | verified by script from ground-truth.json | same | yes | synthetic |
| Bench (captured run, 2026-12-18, values committed in `bench/results.json`): io 3.047 ms, reconstruct 1.181 ms, attribute 0.837 ms, criticalPath 0.920 ms medians over the 100-trace corpus | op latency | `bun run bench`, 30 runs, nearest-rank p95 | same | machine-relative | synthetic corpus |
| BENCHMARKS.md records its own run at 3.077 / 1.344 / 0.865 / 1.000 ms | op latency | earlier run, same environment | same | machine-relative | synthetic |
| Determinism: two generator runs byte-identical (101 files) | corpus regeneration | hash comparison in integration tests | same | yes | synthetic |
| OTel status enum has no origin notion; exception events not guaranteed with Error status | upstream facts | opentelemetry.io docs + issue #4823, checked Dec 2026 | n/a | n/a | upstream fact |
| Broken trace trees from dropped spans | upstream fact | microsoft/agent-framework #5577, checked Dec 2026 | n/a | n/a | upstream fact |

The load-bearing caveat, stated everywhere it matters: **100% attribution on the synthetic corpus is not production accuracy.** The corpus models realistic shapes (bubbled-up tool failures, model errors with cancelled tools, retry storms, truncated exports), but real traces will contain mess it does not: attribute soup, mixed exporters, ids in formats the validator may reject.

## 10. Technical limitations (full list in LIMITATIONS.md)

One graph per file, not per traceId. Clock skew is not corrected (durations clamped to zero, self-time trusted as recorded). Self time can be negative with overlapping children (intentional and visible; the critical path avoids such spans). Only `retry.attempt` is interpreted; traces encoding retries in other conventions under-count unless name or event signals it. Logical operations are structural ((parentSpanId, name) groups). Uncertainty is reported, not resolved. The corpus is synthetic. Benchmarks are machine-relative.

## 11. Integration scenarios

- Post-incident review: point `analyze` at an exported OTel JSON trace, get the origin span and blast radius in one pass.
- CI triage: `corpus`-style acceptance over a curated set of failing-trace fixtures; a new origin classification is a diff.
- Forensic layer next to a tracing platform: the platforms ingest and dashboard; this tool answers a specific question offline, on data you already exported.

## 12. What a reviewer should challenge (and where the answer lives)

- "Synthetic ground truth proves nothing about production." Correct framing: it proves the rules, not the mess; the README and this review say so explicitly, and real-trace mess is listed as the known gap (LIMITATIONS.md).
- "Why not use OTel exception events for attribution?" They are not guaranteed to accompany Error status (opentelemetry.io #4823), and GenAI semconv is still Status: Development. Structure is what exporters actually agree on.
- "Cancelled is not an OTel status value." True; it is this tool's model. OTel has no cancellation status, which is exactly the modeling gap the bucket fills; the claim is documented as ours, not as a standard.
- "What if spans were dropped?" Orphan errors still count as origins, but orphan heads are flagged uncertain because attribution without context is a guess. Dropped spans are a documented real failure mode (microsoft/agent-framework #5577).
- "What went wrong during development?" FAILURES.md: a detached subtree in the generator (caught immediately by the acceptance check, ten mismatches), a retry fan exhausting the root's child budget (traces came out five to seven spans instead of eight to forty), and commander exit codes escaping on subcommands (killed the test runner mid-suite until exitOverride was applied everywhere).

## 13. Verification transcript (2026-12-18)

```text
$ bun test
 79 pass / 0 fail / 2984 expect() calls / Ran 79 tests across 8 files.

$ bun run gate
GATE PASSED (corpus CLI 100/100; coverage 96.4% lines / 100.0% funcs)

$ bun run cli analyze fixtures/corpus/trace-026.json
trace 519b46a8cedfc2b5f9857a83665448eb | 24 spans, 0 open, 0 orphaned
origins: 1  (- 0000000050000008 tool.invoke [error])
propagated: 5 / cancelled: 0 / uncertainty: 0
critical path: 1837 ms over 6 spans / retry amplification: 0.00x
```
