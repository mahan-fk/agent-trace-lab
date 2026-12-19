# RELEASE_CHECKLIST.md — agent-trace-lab

Pre-publication checklist. Items marked AUTHOR need a decision only the repository owner can make.

## 1. Pre-publish repository state (verified 2026-12-18)

- [x] `bun test`: 79 pass / 0 fail (2,984 expect() calls, 8 files)
- [x] `bun run gate`: all checks green (corpus CLI 100/100; coverage 96.4% lines / 100.0% funcs)
- [x] Git: 9 commits, tag `v0.1.0`, clean working tree at packaging time; bench artifacts regenerated and consistent with the README's dated table
- [x] LICENSE: MIT file added at campaign packaging, `Copyright (c) 2026 Mahan` (matches the other five repositories) — holder line confirmed by the author (2026-12-19); package.json already declares MIT
- [x] SECURITY.md, CHANGELOG.md, DECISIONS.md, LIMITATIONS.md, FAILURES.md, BENCHMARKS.md, docs/architecture.md present
- [x] README states the synthetic-corpus caveat in three places (verified numbers, limitations, features)

## 2. Repository description and topics (paste-ready)

Description (145 chars):

```
Offline forensic analyzer for OTel-compatible agent traces: origin vs propagated vs cancelled failure attribution, critical path, retry amplification.
```

Topics (10):

```
opentelemetry  tracing  llm-agents  observability  root-cause-analysis  distributed-tracing  forensics  typescript  bun  developer-tools
```

## 3. Repository-URL check (already applied 2026-12-19)

All `[GITHUB_REPOSITORY_URL]` placeholders in this repository were replaced with `https://github.com/mahan-fk/agent-trace-lab`. Verify before pushing (expect no output):

```bash
grep -rn "GITHUB_REPOSITORY_URL" README.md LINKEDIN_POST.md RELEASE_CHECKLIST.md   # no matches expected
```

## 4. After first push

- [ ] Push, then watch the first CI run (`.github/workflows/ci.yml`, ubuntu + macos, Bun 1.3.14).
- [ ] After the first green run, add the CI badge to the README status area:

```markdown
[![CI](https://github.com/mahan-fk/agent-trace-lab/actions/workflows/ci.yml/badge.svg)](https://github.com/mahan-fk/agent-trace-lab/actions/workflows/ci.yml)
```

- [ ] Verify the workflow filename in the Actions URL before pasting.
- [ ] Optional npm publish (deferred by the author, 2026-12-19; README documents module-path imports, no `exports` map).

## 5. Release v0.1.0

Tag exists locally and ships in the pushed history. GitHub release:

- Title: `v0.1.0 — offline failure attribution`
- Notes draft (paste-ready):

```
First tagged release.

- Span-graph reconstruction from out-of-order exports: orphans, open spans, duplicate ids, parent cycles; iterative core (5000-deep chains safe).
- Three-way failure attribution: originating vs propagated vs cancelled, with explicit uncertainty flags (orphan-error, open-error, multi-origin).
- Critical path by self time, retry amplification, duplicated-work groups; all structure-keyed (only ids, parents, statuses, times, names, events).
- 100-trace deterministic corpus (seed 20261216) with construction-intent ground truth; analyzer matches 100/100 (91 origins, 109 propagated, 46 cancelled).
- 79 tests, release gate green, offline by design (no network, no telemetry).
```

## 6. Security and hygiene

- [x] SECURITY.md present (trust model: trace files are untrusted input; the tool is offline)
- [ ] Run `git log -p | grep -iE "api[_-]?key|AKIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{36}|github_pat_|sk-[A-Za-z0-9]{20}|PRIVATE KEY|Bearer [A-Za-z0-9._-]{20}" | head` once before pushing (expected: no hits)
- [x] .gitignore excludes node_modules; no local paths in committed files
- [x] Actions permissions: read-only contents; no secrets required (verified in ci.yml)

## 7. Manual verification (fresh clone)

```bash
git clone https://github.com/mahan-fk/agent-trace-lab && cd agent-trace-lab
bun install
bun test                                          # expect: 79 pass, 0 fail
bun run gate                                      # expect: GATE PASSED, corpus 100/100
bun run cli analyze fixtures/corpus/trace-026.json   # expect: origins 1 (tool.invoke), propagated 5, critical path 1837 ms
bun run cli corpus                                # expect: corpus: 100/100 match, exit 0
```

Then open the README on github.com and check: the Mermaid pipeline renders, the comparison table is not overflowing on mobile, the `<details>` coverage block collapses, and every relative link resolves.

## 8. LinkedIn launch

This repository is post #2 in the campaign order (see the campaign PUBLICATION_PLAN). The final post is `LINKEDIN_POST.md` in this repo (the repository URL is already in the post body); do one human editorial pass, and keep the two reserved reply facts (the observability platforms' documented scope versus offline programmatic attribution, hedged as "not found in the searches performed (Dec 2026)"; OTel #4823 exception-events and #5577 dropped-spans gaps) for comments.
