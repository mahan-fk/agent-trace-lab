# TECHNICAL_FAQ.md — agent-trace-lab

Anticipated technical questions, answered from the implementation. Interview-grade: every answer names where the claim lives.

## How do you decide which span is the origin?

Structurally. Children close before parents, so in a chain of error spans the deepest one is the first failure in causal order: it is the origin, and its error ancestors are propagated failures (blast radius). The rule yields a clean partition: every error span is an origin or a propagated span, never both, never neither. The alternative, classifying by "has an error ancestor," would blame `agent.run` for a tool failure, which is exactly the mistake the tool exists to prevent.

## What are the uncertainty flags, and when do they fire?

Three kinds, in `attributeFailure`'s report: `orphan-error` (the error's subtree lost its parent context in the export, so placement in the run is a guess), `open-error` (an error span that never closed; it may be a timeout or a lost close event), and `multi-origin` (an error span with multiple failing child branches, where picking one child would be a guess). The tool reports these instead of forcing a single culprit. Uncertainty is reported, not resolved (LIMITATIONS.md).

## How are out-of-order spans, orphans, and cycles handled?

`buildTraceGraph` sorts spans by start time, so arrival order is irrelevant. Duplicate spanIds and parent cycles are rejected (all problems at once, via `Result`). Orphans (spans whose parent is absent from the file) become subtree heads, so their analysis still runs, with the caveat above when they carry errors. Open spans are counted and surfaced in the summary line. All of it is iterative: a 5000-deep chain is a property test, not a stack overflow.

## How is the critical path computed?

Bottom-up in depth order: each span's self time is its duration minus the sum of direct child durations, and the critical path is the root-to-leaf chain maximizing summed self time (where the wall clock actually went). Two deliberate wrinkles: overlapping children can make self time negative, which is left visible rather than clamped (such a span simply contributes its literal, possibly negative, self time to any path through it), and clock skew is not corrected, so the math is only as good as the exporter's timestamps.

## How is retry amplification detected?

A logical operation is defined structurally: a distinct `(parentSpanId, name)` group. Retry spans are identified by one of three structural signals: the name matching retry, an event named retry, or the `retry.attempt` attribute. Retry amplification is retries per distinct logical operation; duplicated work is reported as groups of spans sharing parent and name. It is a definition, not a discovery, and it is printed in the CLI output so the numbers are never mysterious.

## Why should I believe the 100/100 corpus result?

Because it is two independent implementations agreeing. The corpus manifest records what the generator *intended* (which span was designated the origin, which ancestors were marked as bubbled-up failure) at generation time, in the generator, without importing the analyzer. The acceptance check then compares the analyzer against that manifest for all 100 traces. If both sides shared code, the check would be circular and worthless; the development history in FAILURES.md (a detached subtree that only the acceptance check caught) is the proof it earns its keep.

## And what does 100/100 not prove?

Production accuracy. The corpus is generated, not harvested: it models realistic shapes (tool-failure origins with bubbled-up ancestors, model errors with cancelled tools, retry storms, truncated exports, orphans), but real traces will contain mess it does not: attribute soup, mixed exporters, and ids in formats the validator may reject (it requires non-empty string ids, not OTel hex widths). The number proves the rules are implemented as specified; it does not promise the same fractions on your traffic.

## Why does the tool ignore OpenTelemetry semantic conventions?

Because convention drift cannot be allowed to silently change attribution. The analyzer reads ids, parent links, statuses, times, names, and events; the only attribute key it touches is `retry.attempt`, and only as one of three structural retry signals. The corpus deliberately carries benign attributes (`model.name`, `tool.kind`) that the analyzer must ignore. This is what makes the tool work on traces from any SDK that emits the structural basics, which is the part every OTel-compatible exporter actually agrees on.

## Is `cancelled` an OpenTelemetry status?

No, and the README says so: it is this tool's model, not an OTel standard value. The OTel span status enum is Unset/Ok/Error, with no notion of originating versus propagated failure and no cancellation status; exception events are not even guaranteed to accompany Error status (opentelemetry.io #4823). The three-way attribution is the tool's answer to that modeling gap, and GenAI semantic conventions are still Status: Development, so keying on structure is also the stable choice.

## What happens if the export dropped spans?

Attribution degrades honestly. Orphan errors still count as origins (the error is real), but their orphan heads are flagged uncertain because placement without context is a guess. Broken trace trees from dropped spans are a documented real failure mode (microsoft/agent-framework #5577), and the reconstruction stage surfaces the orphan and open-span counts in the first summary line, so you know how much to trust the rest.

## How do I run it on a real trace?

Export a single trace as JSON (bare array of spans, or `{ "spans": [...] }`) and run `analyze file.json`. The read layer validates everything up front and reports all problems in one pass, so a malformed export tells you every reason, not the first. One caveat: one graph per file; a file mixing multiple traceIds still builds a single tree, and cross-trace correlation is out of scope.

## How would I extend it?

Follow the existing contract: a new analysis rule needs unit shapes in `test/unit/`, corpus coverage, and an entry in the ground-truth manifest if it changes attribution. Keep the corpus deterministic (`bun run fixtures` regenerates byte-identically; a regression is a diff, not a rerun). Keep the style: `Result` values over throws, no recursion in core, structure-keyed logic only (CONTRIBUTING section of the README).

## What went wrong during development?

FAILURES.md: the multi-branch generator created a mid span and a deep leaf but never attached the mid span to its parent, so both were silently absent from every emitted trace (caught immediately by the acceptance check, ten mismatches); retry attempts attached directly under the root exhausted its child budget, so traces came out with five to seven spans instead of eight to forty (fixed by routing attempts under an orchestrator span); and commander's exitOverride was initially set only on the program, so a missing argument surfaced on the subcommand and killed the test runner mid-suite. Each is now covered by a test or gate check that would fail if it came back.
