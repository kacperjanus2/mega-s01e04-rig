export type DigestStatus = 'ok' | 'retry' | 'fail';

export type DigestRow = {
  job: string;
  /** Owner on the last event, including an explicit null. */
  owner: string | null;
  /** All valid events for this job, including retries and failures. */
  runs: number;
  /** Events whose status is retry. */
  retries: number;
  lastStatus: DigestStatus;
  /** Most recent supplied error, retained after recovery; null if none. */
  lastError: string | null;
  /** Earliest event's original timestamp, with its offset unchanged. */
  firstAt: string;
  /** Latest event's original timestamp, with its offset unchanged. */
  lastAt: string;
};

/** Per-night event totals, not counts of jobs grouped by their last status. */
export type DigestCounts = {
  ok: number;
  retry: number;
  fail: number;
};

export type NightDigest = {
  /** One row per job, sorted by job in ascending code-unit order. */
  rows: DigestRow[];
  /** Nonblank lines with invalid JSON or an invalid event shape. */
  badLines: number;
  /** Includes every valid event once; excludes bad and blank lines. */
  counts: DigestCounts;
};

/** Null means the file is missing; an existing empty file has a NightDigest. */
export type ReadNightResult = NightDigest | null;

/**
 * Contract for the named readNight export in src/digest/reader.ts.
 * Reads runsDir/<night>.jsonl synchronously; night is a YYYY-MM-DD filename stem.
 *
 * Valid events have an offset-bearing ISO 8601 at timestamp, a string job,
 * a DigestStatus status, a string or null owner, and an optional string error.
 * Additional properties are ignored. Invalid JSON and invalid event shapes each
 * add one to badLines and are skipped; blank lines are ignored.
 *
 * Events are ordered by timestamp instant, with later file lines breaking ties.
 * This order decides firstAt, lastAt, lastStatus, owner, and the last supplied
 * error. Preserve timestamp strings verbatim, even across differing offsets.
 * lastError is null only when no event for the job supplies an error.
 *
 * For 2026-10-28, fixtures/refresh has runs 4, retries 3, lastStatus ok,
 * and lastError "upstream 503". The night has five rows, badLines 1,
 * and counts { ok: 10, retry: 4, fail: 1 }.
 *
 * Missing files return null. Existing empty or blank-only files return
 * { rows: [], badLines: 0, counts: { ok: 0, retry: 0, fail: 0 } }.
 * Files containing only bad lines also return empty rows and zero counts,
 * but retain their badLines count. Other filesystem errors propagate.
 */
export type ReadNight = (runsDir: string, night: string) => ReadNightResult;
