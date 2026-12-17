# CHANGELOG

## 0.1.0

Initial release.

- Core: span model and Result type; buildTraceGraph with out-of-order arrival, duplicate
  spanId and parent-cycle detection, orphan classification, and depth computation;
  criticalPath by summed self time; retryAmplification and duplicatedWork keyed on
  (parentSpanId, name); attributeFailure with origins, propagated, cancelled, and
  uncertainty buckets (orphan errors, open errors, ambiguous multi-origin).
- Adapter: readTrace and readTraceDir with all-problem structural validation.
- CLI: analyze (per-trace forensic summary) and corpus (100-trace ground-truth
  comparison with itemized misses); exit codes 0/1/2.
- Fixtures: deterministic corpus generator (mulberry32, seed 20261216), 100 traces in
  seven scenario categories with construction-intent ground truth, byte-identical on
  regeneration.
- Tests: 79 tests (unit, integration, adversarial with fast-check); 96.4% line and
  100% function coverage on src/.
- Bench and chart: corpus timings with nearest-rank p95, zero-dependency SVG chart with
  origin/blast-radius waterfall.
- Tooling: biome (2-space, single quotes, width 100), tsc strict, release gate, CI
  workflow on an ubuntu and macos matrix.
