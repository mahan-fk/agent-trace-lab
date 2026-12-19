# LinkedIn post — agent-trace-lab (FINAL)

Angle: the location of an error is not its origin. Published as-is after one human editorial pass by the author, per campaign rule.

## Post

A failed agent run in my test corpus: 24 spans, 6 error statuses. One span caused the failure. The trace does not tell you which.

Every tracing dashboard renders that as a wall of red. The outermost spans (agent.run, model.chat) are almost never the culprit, but they are the first thing everyone looks at.

So I built an offline forensic analyzer for OTel-compatible JSON agent traces:

- Reconstructs the span graph from out-of-order exports: orphan spans, spans that never closed, parent cycles.
- Attributes each failure: the ORIGINATING span, the errors PROPAGATED upward from it, and the CANCELLED spans that were never failures at all.
- Flags uncertainty instead of guessing: orphan errors, open error spans, multiple failing branches.
- Adds critical-path latency (self-time based), retry amplification, and duplicated-work groups.

The attribution rule is simple and structural: children close before parents, so the deepest error in a chain is the first failure in causal order. Everything above it is blast radius.

Evidence: a 100-trace deterministic corpus, 2,202 spans, with ground truth recorded at generation time by the generator, independently of the analyzer. It matches 100/100: 91 origins, 109 propagated errors, 46 cancelled spans identified.

The corpus is synthetic, and I will not dress that up: 100% on it proves the rules work, not that your exporter's mess will behave the same.

The tool reads a local JSON file and reports. No network, no server, no telemetry.

Repo: https://github.com/mahan-fk/agent-trace-lab

Try the worked example: bun run cli analyze fixtures/corpus/trace-026.json — six failures, one origin.

#OpenTelemetry #LLMOps

---

## Posting notes (not part of the post)

- Hook rationale: first-person declaration with two checkable numbers (24 spans, 6 errors) inside the mobile fold (~125 chars), anchored honestly to the synthetic test corpus; the tension line "The trace does not tell you which" creates the curiosity gap. No question opener, no "you"-addressed phrasing, no bait.
- Character count of the post body: 1,671 characters (re-measured by code after the 2026-12-19 reconciliation edits; includes the repository URL and hashtags), within the 1,200–2,000 target band.
- Hashtags: two narrow ones; both are searchable keywords also present in the copy.
- Banned-phrase check: no "excited/thrilled", no "game changer", "revolutionary", "cutting-edge", "seamless", "next-generation"; no invented anecdotes; every number is reproducible from the committed corpus.
- First-comment fallback (if reach is weak or the link moves to a comment): "Repo: https://github.com/mahan-fk/agent-trace-lab — the corpus check is one command: bun run cli corpus prints 100/100 match against ground truth."
- Reserved fact 1 (for replies asking "doesn't my observability tool already do root-cause?"): the studied platforms (Phoenix, Langfuse, LangSmith, Weave, OpenLLMetry) document dashboards, datasets, and ingestion; LangSmith's "Engine" claims automated root-cause diagnosis with no published algorithm. Offline, programmatic origin/propagated/cancelled attribution with a testable rule was not found in their docs in the searches performed (Dec 2026).
- Reserved fact 2 (for replies asking "why not use OTel exception events?"): exception events are not guaranteed to accompany Error status (opentelemetry.io #4823), and dropped spans produce broken trees (microsoft/agent-framework #5577). That is why attribution keys on span structure only and flags orphans as uncertain rather than guessing.
- Link placement: repo link in the post body (personal profile).
