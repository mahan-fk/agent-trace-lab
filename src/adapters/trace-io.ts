import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { err, ok, type Result, type Span } from '../core/types';

export interface TraceFile {
  path: string;
  spans: Span[];
}

// ground-truth.json is the corpus manifest, not a trace; the directory reader
// treats it as metadata and skips it.
const MANIFEST_FILE = 'ground-truth.json';

const STATUSES: ReadonlySet<string> = new Set(['ok', 'error', 'cancelled']);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function finiteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

// Every structural requirement of the span model, one message per violation,
// so callers can report all problems in one pass instead of whack-a-mole.
function spanProblems(raw: unknown, index: number): string[] {
  const where = `span[${index}]`;
  if (!isPlainObject(raw)) {
    return [`${where}: must be an object`];
  }
  const problems: string[] = [];
  if (!nonEmptyString(raw.traceId)) {
    problems.push(`${where}: traceId must be a non-empty string`);
  }
  if (!nonEmptyString(raw.spanId)) {
    problems.push(`${where}: spanId must be a non-empty string`);
  }
  if (raw.parentSpanId !== null && !nonEmptyString(raw.parentSpanId)) {
    problems.push(`${where}: parentSpanId must be null or a non-empty string`);
  }
  if (!nonEmptyString(raw.name)) {
    problems.push(`${where}: name must be a non-empty string`);
  }
  if (!nonEmptyString(raw.kind)) {
    problems.push(`${where}: kind must be a non-empty string`);
  }
  if (!finiteNumber(raw.startTime)) {
    problems.push(`${where}: startTime must be a finite number`);
  }
  if (raw.endTime !== null && !finiteNumber(raw.endTime)) {
    problems.push(`${where}: endTime must be null or a finite number`);
  } else if (
    finiteNumber(raw.endTime) &&
    finiteNumber(raw.startTime) &&
    raw.endTime < raw.startTime
  ) {
    problems.push(`${where}: endTime precedes startTime`);
  }
  if (typeof raw.status !== 'string' || !STATUSES.has(raw.status)) {
    problems.push(`${where}: status must be one of: ok, error, cancelled`);
  }
  if (!isPlainObject(raw.attributes)) {
    problems.push(`${where}: attributes must be an object`);
  } else {
    for (const [key, value] of Object.entries(raw.attributes)) {
      if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') {
        problems.push(`${where}: attributes.${key} must be a string, number or boolean`);
      }
    }
  }
  if (!Array.isArray(raw.events)) {
    problems.push(`${where}: events must be an array`);
  } else {
    for (let i = 0; i < raw.events.length; i += 1) {
      const event = raw.events[i];
      if (!isPlainObject(event) || !nonEmptyString(event.name) || !finiteNumber(event.ts)) {
        problems.push(`${where}: events[${i}] must be an object with a name and a finite ts`);
      }
    }
  }
  return problems;
}

// Validated only: parseSpans guarantees the shapes before this runs.
function toSpan(raw: Record<string, unknown>): Span {
  const attributes: Record<string, string | number | boolean> = {};
  if (isPlainObject(raw.attributes)) {
    for (const [key, value] of Object.entries(raw.attributes)) {
      if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
        attributes[key] = value;
      }
    }
  }
  const events: { name: string; ts: number }[] = [];
  if (Array.isArray(raw.events)) {
    for (const event of raw.events) {
      if (isPlainObject(event) && nonEmptyString(event.name) && finiteNumber(event.ts)) {
        events.push({ name: event.name, ts: event.ts });
      }
    }
  }
  return {
    traceId: raw.traceId as string,
    spanId: raw.spanId as string,
    parentSpanId: (raw.parentSpanId as string | null) ?? null,
    name: raw.name as string,
    kind: raw.kind as string,
    startTime: raw.startTime as number,
    endTime: raw.endTime as number | null,
    status: raw.status as Span['status'],
    attributes,
    events,
  };
}

export function parseSpans(text: string): Result<Span[]> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    return err(`invalid JSON (${reason})`);
  }
  let rawSpans: unknown[];
  if (Array.isArray(parsed)) {
    rawSpans = parsed;
  } else if (isPlainObject(parsed) && Array.isArray(parsed.spans)) {
    rawSpans = parsed.spans;
  } else {
    return err('expected a JSON array of spans or an object with a spans array');
  }
  const problems: string[] = [];
  for (let i = 0; i < rawSpans.length; i += 1) {
    problems.push(...spanProblems(rawSpans[i], i));
  }
  if (problems.length > 0) {
    return err(problems.join('; '));
  }
  const spans = rawSpans.map((raw) => toSpan(raw as Record<string, unknown>));
  return ok(spans);
}

export function readTrace(path: string): Result<Span[]> {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    return err(`${path}: cannot read file (${reason})`);
  }
  const result = parseSpans(text);
  if (!result.ok) {
    return err(`${path}: ${result.error}`);
  }
  return result;
}

export function readTraceDir(dir: string): Result<TraceFile[]> {
  let names: string[];
  try {
    if (!statSync(dir).isDirectory()) {
      return err(`${dir}: not a directory`);
    }
    names = readdirSync(dir);
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    return err(`${dir}: cannot read directory (${reason})`);
  }
  const traceNames = names
    .filter((name) => name.endsWith('.json') && name !== MANIFEST_FILE)
    .sort();
  const files: TraceFile[] = [];
  const problems: string[] = [];
  for (const name of traceNames) {
    const path = join(dir, name);
    const result = readTrace(path);
    if (result.ok) {
      files.push({ path, spans: result.value });
    } else {
      problems.push(result.error);
    }
  }
  if (problems.length > 0) {
    return err(problems.join('; '));
  }
  return ok(files);
}
