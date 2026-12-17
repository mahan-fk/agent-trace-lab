# LinkedIn launch post

## Post

Hook (first line): Whose fault was it: the tool, the retry, or the model?

Body (first person, 150-260 words):

When my agent runs failed, the trace gave me a wall of red spans and no answers. Twelve
error statuses, four cancellations, and no way to tell the culprit from the bystanders. So
I built a small forensic analyzer for OTel-compatible traces, and the rule that changed
everything is embarrassingly simple: children close before parents, so the deepest error
in a chain is the first failure. Everything above it just got marked as failed while the
error bubbled up.

That single structural rule splits a wall of red into three honest buckets: origins (the
span that actually failed first), propagated (ancestors the failure bubbled through), and
cancelled (work that was abandoned, not broken). When structure cannot decide, like errors
inside subtrees whose parent context was lost in the export, or error spans that never
closed, the tool says so instead of guessing.

I made it earn trust the hard way: a 100-trace corpus with ground truth recorded at
generation time, and a gate that only passes if the independent analyzer reproduces every
origin, every propagated count, every cancelled tool, on all 100. It also draws the blast
radius as a waterfall: one red bar for the origin, green outlines for everything the
failure touched. Fully offline, no telemetry, no attribute-convention guesswork.

## First comment

[REPO_URL]

Try it on the committed corpus:

- bun run cli analyze fixtures/corpus/trace-026.json
- bun run cli corpus

## Visual spec

Use bench/chart.svg (760x520, deterministic, zero dependencies). Panel one is a real
trace waterfall, trace-047 (model-error, 24 spans): lanes ordered by start time with
depth-indented span names; the originating failed span (model.chat) is a solid red bar
(#cf222e); the propagated agent.run span and the four cancelled tool spans are outlined
with green borders (#1a7f37); ok spans are blue; open spans are gray. Panel two shows the
four bench medians (io, reconstruct, attribute, criticalPath) as labeled latency bars
with p95 captions. The subtitle carries the real numbers for the chosen trace: spans,
origins, propagated, cancelled, critical path, retry amplification.

## Timing plan

Publish Tuesday through Thursday, 8-10am ET. That window catches the morning scroll of
US engineering audiences and leaves the post a full workday to accumulate comments before
the feed cools.

## Metrics to watch

- Impressions and reactions on the hook line (the question is the targeting).
- Comments that describe their own failure walls: those are the users.
- Clicks to the repo and, downstream, stars and clones.
- Runs of the two commands: corpus adoption matters more than reads.
- Follow-on shares by observability and agent-tooling practitioners.
