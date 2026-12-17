#!/usr/bin/env bun
// Entry point bridge only: the commander wiring lives in src/cli/cli.ts so the
// whole CLI surface stays testable in process; this file just hands over the
// real argv and applies the exit code.

import { runCli } from './cli';

process.exit(await runCli(process.argv.slice(2)));
