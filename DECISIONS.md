# DECISIONS

## Structure-keyed, never semconv-keyed

Attribution never interprets attribute names as OpenTelemetry semantic conventions. Two
rules force this honesty. First, the analyzer only reads ids, parent links, statuses,
times, names, and events; the only attribute key it inspects is retry.attempt, and only
because the retry signal is defined as one of three structural indicators (the name
matching retry, an event named retry, or that attribute). Second, the fixture corpus
carries benign attributes (model.name, tool.kind) that the analyzer must ignore, so a
change in vendor conventions cannot silently change attribution. The payoff: the tool
works on traces from any SDK that emits ids, parents, statuses, and times, which is the
part every OTel-compatible exporter actually agrees on.

## Deepest-error attribution

In a chain of error spans, the deepest one is the origin and its error ancestors are
propagated failures. The causal argument: children close before their parents, so when a
tool fails at 12:00:05 and the agent run fails at 12:00:06, the tool failed first.
Classifying by "has an error ancestor" instead would mark the tool itself as propagated
whenever any ancestor also failed, which inverts the story exactly where it matters (the
tool-failure corpus traces would blame agent.run). The current rule also yields a clean
partition: every error span is an origin or a propagated span, never both, never neither.
When structure cannot decide (orphan context lost, error span still open, multiple failing
child branches), the span goes to uncertainty instead of being forced into a bucket.

## Ground truth from construction, not from the code under test

The corpus manifest records what the generator intended (which span was designated the
origin, which ancestors were marked as bubbled-up failure, how many tools were
cancelled) at generation time, in the generator, without importing the analyzer. The
corpus acceptance check then compares the independently implemented analyzer against that
manifest for all 100 traces. Two implementations of the same rules agreeing across 2202
spans is the actual test; if both sides shared code, the check would be circular and
worthless. The generator is also byte-deterministic (single PRNG stream, fixed seed), so
anyone can regenerate and compare hashes, and a regression is a diff, not a rerun.

## Offline by design

No network access anywhere: the CLI reads local files, the bench times local code, the
gate spawns local processes. No LLM calls, no lookups, no telemetry. The point is
forensics on data you already have; a forensic tool that phones home is a liability. This
also makes CI (ubuntu and macos matrix, 15-minute timeout) hermetic and the gate
reproducible on a laptop.

## Smaller calls worth recording

- Result pattern everywhere anything can fail, so readTrace and buildTraceGraph report
  problems as values and callers handle them visibly.
- Iterative algorithms only in the core (no recursion), because adversarial input
  includes a 5000-deep span chain and stack safety is a property, not a hope.
- Exit code mapping: 0 success/help/version, 1 analysis failure or corpus mismatch,
  2 usage error; commander's exitOverride is applied to the program and each subcommand
  because usage errors surface on the subcommand where the argument validation runs.
- Coverage exemption only for the four-line argv bridge that solely runs as a spawned
  process; the gate verifies it through CLI subprocess tests and the corpus check, and
  says so in its output rather than hiding the exemption.
