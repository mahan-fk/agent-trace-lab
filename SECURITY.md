# SECURITY

- **Offline by design.** The CLI, the gate, the bench, and the fixture generator make no
  network requests. Dependencies (commander at runtime; biome, typescript, fast-check,
  and bun types at dev time) are installed from the lockfile and pinned.

- **Untrusted input is data, not code.** Traces are read with node:fs and parsed with
  JSON.parse; nothing is evaluated, imported, or executed from trace content. Validation
  is structural (types, finiteness, allowed statuses) and every violation is reported as
  a string, never as an exception that could leak a stack into a report.

- **No secrets handling.** The tool reads trace files you point it at and prints span
  ids, names, statuses, and timings. It has no credentials, tokens, or keys, sends
  nothing anywhere, and writes only bench artifacts (results.json, results.csv,
  chart.svg) plus a coverage directory during gated runs.

- **Path handling.** readTrace and readTraceDir read exactly the paths given, use only
  synchronous read APIs, and do not follow or write symlinks. Errors (missing files,
  unreadable directories) are returned as Result errors with the offending path.

- **Generated artifacts are trusted only after validation.** The gate accepts the chart
  only if it starts with an svg tag, ends with the closing tag, and contains no NaN or
  undefined; the corpus is accepted only when all 100 traces match the committed ground
  truth through the real CLI.

- **Reporting posture.** If you publish charts or excerpts, remember that traces can
  contain names, prompts, and endpoints from your own systems; this tool prints span
  names and ids verbatim and does not redact, because forensics needs the originals.
