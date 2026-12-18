# LIMITATIONS

- **One graph per file, not per traceId.** buildTraceGraph builds a single tree from all
  spans handed to it. A file that mixes multiple traceIds still builds one graph;
  cross-trace correlation, joining, and multi-trace rollups are out of scope. The corpus
  files each contain exactly one trace.

- **Clock skew is not corrected.** Times are trusted as recorded. If an exporter clock
  jumps, children can appear to outlive parents; duration is clamped to zero so nothing
  crashes, but the self-time math on such spans is only as good as the timestamps.

- **Self time can be negative.** Self time is defined literally as duration minus the
  sum of direct child durations. Overlapping children (parallel calls sharing a parent
  window) can make that difference negative; such a span contributes its literal,
  possibly negative, self time to any path through it rather than being clamped.
  This is intentional and visible rather than hidden.

- **Only one attribute key is interpreted.** retry.attempt is a structural retry signal
  by definition; every other attribute is ignored. Traces that encode retries in a
  different convention will under-count retries unless the name or an event also signals
  it.

- **Logical operations are structural.** A logical operation is a distinct
  (parentSpanId, name) group. Same name under a different parent counts as a different
  operation; a retried operation whose parent is missing (orphaned) groups under the
  orphan head. This is a definition, not a discovery, and it is documented in the CLI
  output so numbers are never mysterious.

- **Uncertainty is reported, not resolved.** Orphan-subtree errors, open error spans,
  and multi-origin errors are flagged with reasons; the tool does not guess a single
  culprit for them.

- **The corpus is synthetic.** The 100 traces model realistic shapes (bubbled-up tool
  failures, model errors with cancelled tools, retry storms, truncated exports) but they
  are generated, not harvested from production. Real traces will contain mess the corpus
  does not: attribute soup, mixed exporters, and ids in formats the validator may reject
  (the validator requires non-empty string ids, not OTel hex widths).

- **Benchmarks are machine-relative.** The reported medians and p95s are for this
  repository's verification machine (bun 1.3.14 on Linux); treat them as orders of
  magnitude, not absolutes.
