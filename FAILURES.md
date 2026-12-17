# FAILURES

## The failure taxonomy the analyzer reports

- **Tool-failure origin.** A deep tool span fails and every ancestor is marked error as
  the failure bubbles up. The analyzer reports one origin and the ancestor chain as
  propagated. Corpus traces trace-026 to trace-045 model this; trace-026 attributes to
  `tool.invoke` with five propagated ancestors, exactly as the ground truth records.

- **Model error with tool cancellation.** A model.chat span fails and its tool children
  are cancelled rather than failed. The model span is the origin (no error descendant),
  the tools land in cancelled, and the outer agent.run shows up as the single propagated
  span. Trace-047 is the worked example: one origin, one propagated, four cancelled.

- **Retry storms.** The same logical operation runs k times under one parent. The
  analyzer reports retries per logical operation and the duplicated-work groups; failing
  attempt storms add the failed attempts as origins.

- **Orphaned errors.** The parent context is gone, so an error subtree cannot be placed
  in the run. The error itself is still an origin, and the orphan head is flagged as
  uncertain because attribution without context is a guess.

- **Truncated exports.** Open spans are counted; an open error span is both an origin
  and an uncertainty entry (it may be a timeout or a lost close event).

## Failures found and fixed while building this tool

The development process itself surfaced three bugs worth recording, all caught by the
verification pipeline rather than by review.

- **Detached subtree in the generator.** The multi-branch scenario created a mid span and
  a deep leaf but never attached the mid span to its branch parent, so both were silently
  absent from every emitted trace. The corpus acceptance check caught it immediately:
  all ten multi-branch traces mismatched on missing origins. This is the ground-truth
  design earning its keep; a circular check would have passed.

- **Retry fan filled the root's growth slots.** Retry attempts were attached directly
  under the root, and with up to six attempts the root's child budget (max four) was
  exhausted by locked spans, so generic tree growth stopped and traces came out with
  five to seven spans instead of eight to forty. An integration assertion on the span
  range caught it; the fix routes attempts under an agent.plan orchestrator.

- **Commander exit codes escaped on subcommands.** exitOverride was set on the program,
  but a missing required argument surfaces on the subcommand, where no override was
  registered, so the CLI called process.exit(1) and killed the test runner mid-suite.
  The fix applies exitOverride to the program and each subcommand, and the in-process
  exit-code tests pin the mapping (help and version 0, usage 2).

Each of these is now covered by a test or a gate check that would fail if it came back.
