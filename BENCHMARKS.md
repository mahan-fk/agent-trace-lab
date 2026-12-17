# BENCHMARKS

## Measured results

Full corpus pass (100 traces, 2202 spans), bun 1.3.14 on Linux, 30 measured runs after 3
warmups per operation:

| Operation | Median (ms) | p95 (ms) | Runs |
| --- | --- | --- | --- |
| io (read + validate 100 files) | 3.077 | 5.258 | 30 |
| reconstruct (100 graphs) | 1.344 | 2.064 | 30 |
| attribute (100 failure reports) | 0.865 | 1.237 | 30 |
| criticalPath (100 paths) | 1.000 | 1.450 | 30 |

In per-trace terms that is roughly 31 microseconds to read and validate a trace, 13
microseconds to reconstruct its graph, and under ten microseconds each to attribute
failures or compute the critical path. A 100-trace corpus pass is single-digit
milliseconds end to end, so the tool is comfortably interactive on real agent runs.

## Method

One "run" of an operation applies it to the whole corpus: io re-reads all 100 files from
disk, reconstruct builds all 100 graphs, attribute and criticalPath process 100
pre-built graphs. Timings come from process.hrtime.bigint() around each run. Warmups
(3) are discarded; the 30 measured runs are sorted and percentiles use the nearest-rank
method (p50 median, p95 as the value at rank ceil(0.95 n)). results.json and results.csv
are written without dates so successive runs diff cleanly, and the environment block
records the bun version and platform next to the numbers.

## Reproduce

```bash
bun install
bun run bench     # writes bench/results.json and bench/results.csv
bun run chart     # renders bench/chart.svg (waterfall + latency bars)
bun run gate      # lint, types, tests, coverage, corpus, chart, hygiene
```

Numbers vary by machine and by background load; the medians above were stable across
repeated runs on the verification machine (the gate re-runs bench on every invocation),
but treat cross-machine comparisons as indicative only.
