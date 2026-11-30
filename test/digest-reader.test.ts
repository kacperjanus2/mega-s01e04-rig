import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readNight } from '../src/digest/reader.js';

const night = '2026-10-28';
const emptyDigest = { rows: [], badLines: 0, counts: { ok: 0, retry: 0, fail: 0 } };
const event = {
  at: '2026-10-28T23:00:00+01:00', job: 'job', status: 'ok', owner: 'rook',
};

describe('readNight', () => {
  let runsDir: string;

  beforeEach(() => {
    runsDir = mkdtempSync(join(tmpdir(), 'rig-reader-'));
  });

  afterEach(() => {
    rmSync(runsDir, { recursive: true, force: true });
  });

  function writeEvents(events: unknown[]) {
    writeFileSync(join(runsDir, `${night}.jsonl`), events.map((value) => JSON.stringify(value)).join('\n'));
  }

  it('aggregates the real night, retaining errors after recovery and counting events', () => {
    expect(readNight('runs', night)).toEqual({
      badLines: 1,
      counts: { ok: 10, retry: 4, fail: 1 },
      rows: [
        {
          job: 'digest/render', owner: null, runs: 1, retries: 0, lastStatus: 'ok', lastError: null,
          firstAt: '2026-10-29T05:41:09+01:00', lastAt: '2026-10-29T05:41:09+01:00',
        },
        {
          job: 'fixtures/refresh', owner: 'rook', runs: 4, retries: 3, lastStatus: 'ok', lastError: 'upstream 503',
          firstAt: '2026-10-29T01:30:00+01:00', lastAt: '2026-10-29T01:37:00+01:00',
        },
        {
          job: 'lane/sync', owner: 'rook', runs: 8, retries: 1, lastStatus: 'ok', lastError: 'lock held',
          firstAt: '2026-10-28T23:00:06+01:00', lastAt: '2026-10-29T05:00:04+01:00',
        },
        {
          job: 'notes/backup', owner: 'lane-07', runs: 1, retries: 0, lastStatus: 'fail', lastError: 'quota exceeded',
          firstAt: '2026-10-29T04:00:01+01:00', lastAt: '2026-10-29T04:00:01+01:00',
        },
        {
          job: 'rig/rotate-logs', owner: 'lane-07', runs: 1, retries: 0, lastStatus: 'ok', lastError: null,
          firstAt: '2026-10-28T23:00:02+01:00', lastAt: '2026-10-28T23:00:02+01:00',
        },
      ],
    });
  });

  it('orders shuffled events by instant across offsets, preserving the original timestamps', () => {
    writeEvents([
      { ...event, at: '2026-10-29T00:30:00Z', owner: null },
      { ...event, at: '2026-10-29T01:00:00+02:00', status: 'retry', error: 'old error' },
      { ...event, at: '2026-10-28T20:00:00-04:00', status: 'fail', error: 'latest error' },
    ]);
    expect(readNight(runsDir, night)).toEqual({
      badLines: 0,
      counts: { ok: 1, retry: 1, fail: 1 },
      rows: [{
        job: 'job', owner: null, runs: 3, retries: 1, lastStatus: 'ok', lastError: 'latest error',
        firstAt: '2026-10-29T01:00:00+02:00', lastAt: '2026-10-29T00:30:00Z',
      }],
    });
  });

  it('breaks equal-instant ties by line, including owner, timestamps, and supplied errors', () => {
    writeEvents([
      { ...event, at: '2026-10-28T23:00:00+01:00', status: 'fail', error: 'first' },
      { ...event, at: '2026-10-28T22:00:00.000Z', status: 'retry', owner: 'other', error: '' },
      { ...event, at: '2026-10-28T18:00:00-04:00', owner: null },
    ]);
    expect(readNight(runsDir, night)?.rows).toEqual([{
      job: 'job', owner: null, runs: 3, retries: 1, lastStatus: 'ok', lastError: '',
      firstAt: '2026-10-28T23:00:00+01:00', lastAt: '2026-10-28T18:00:00-04:00',
    }]);
  });

  it('sorts jobs by code units and treats special object keys as ordinary job names', () => {
    writeEvents(['a', '__proto__', 'Z', 'constructor', 'A', ''].map((job) => ({ ...event, job })));
    const digest = readNight(runsDir, night);
    expect(digest?.rows.map((row) => row.job)).toEqual(['', 'A', 'Z', '__proto__', 'a', 'constructor']);
    expect(digest?.rows.every((row) => row.runs === 1 && row.lastError === null)).toBe(true);
    expect(digest?.counts).toEqual({ ok: 6, retry: 0, fail: 0 });
  });

  it('compares fractional instants beyond milliseconds before applying line-order ties', () => {
    writeEvents([
      { ...event, at: '2026-10-28T22:00:00.0009Z', status: 'fail', error: 'newest' },
      { ...event, at: '2026-10-28T23:00:00.00010+01:00', status: 'retry', error: 'earliest' },
      { ...event, at: '2026-10-28T22:00:00.000100Z', owner: null },
    ]);
    expect(readNight(runsDir, night)?.rows).toEqual([{
      job: 'job', owner: 'rook', runs: 3, retries: 1, lastStatus: 'fail', lastError: 'newest',
      firstAt: '2026-10-28T23:00:00.00010+01:00', lastAt: '2026-10-28T22:00:00.0009Z',
    }]);
  });

  it.each([
    null, [], 42, 'text', {},
    { ...event, at: undefined },
    { ...event, at: 123 },
    { ...event, at: 'not a timestamp' },
    { ...event, at: '2026-10-28T23:00:00' },
    { ...event, at: '2026-02-30T23:00:00Z' },
    { ...event, at: '2026-10-28T25:00:00Z' },
    { ...event, at: '2026-10-28T23:00:00+25:00' },
    { ...event, job: undefined },
    { ...event, job: null },
    { ...event, status: undefined },
    { ...event, status: 'unknown' },
    { ...event, owner: undefined },
    { ...event, owner: 1 },
    { ...event, error: null },
    { ...event, error: 1 },
  ])('counts an invalid event shape without discarding valid neighbors: %j', (invalid) => {
    writeEvents([event, invalid, { ...event, owner: null, extra: { ignored: true } }]);
    const digest = readNight(runsDir, night);
    expect(digest?.badLines).toBe(1);
    expect(digest?.counts).toEqual({ ok: 2, retry: 0, fail: 0 });
    expect(digest?.rows).toEqual([{
      job: 'job', owner: null, runs: 2, retries: 0, lastStatus: 'ok', lastError: null,
      firstAt: event.at, lastAt: event.at,
    }]);
  });

  it('ignores blank CRLF lines and recovers from malformed JSON, including a truncated final line', () => {
    writeFileSync(join(runsDir, `${night}.jsonl`), `\r\n \t\r\n{broken}\r\n${JSON.stringify(event)}\r\n{"at":`);
    expect(readNight(runsDir, night)).toMatchObject({
      badLines: 2, counts: { ok: 1, retry: 0, fail: 0 }, rows: [{ job: 'job', runs: 1 }],
    });
  });

  it('returns null for a missing night or missing runs directory', () => {
    expect(readNight(runsDir, night)).toBeNull();
    expect(readNight(join(runsDir, 'missing'), night)).toBeNull();
  });

  it.each(['', ' \n\t\r\n'])('returns an empty digest for empty or blank-only contents: %j', (contents) => {
    writeFileSync(join(runsDir, `${night}.jsonl`), contents);
    expect(readNight(runsDir, night)).toEqual(emptyDigest);
  });

  it('returns zero event totals and the bad-line count for an entirely invalid file', () => {
    writeFileSync(join(runsDir, `${night}.jsonl`), 'bad JSON\nnull\n{}\n\n');
    expect(readNight(runsDir, night)).toEqual({ ...emptyDigest, badLines: 3 });
  });

  it.each([
    '', '../2026-10-28', '../../2026-10-28', '/2026-10-28', '..\\2026-10-28',
    '2026-10-28.jsonl', '2026-10-28/other', '2026-10-28\0', '2026-10-28\n',
    '2026-1-28', '2026-13-01', '2026-02-29',
  ])('returns null for a malformed night before accessing the filesystem: %j', (invalid) => {
    // A file used as runsDir would cause ENOTDIR if the reader tried to access it.
    const notDirectory = join(runsDir, 'file');
    writeFileSync(notDirectory, '');
    expect(readNight(notDirectory, invalid)).toBeNull();
  });

  it('accepts a valid leap-day filename', () => {
    writeFileSync(join(runsDir, '2028-02-29.jsonl'), '');
    expect(readNight(runsDir, '2028-02-29')).toEqual(emptyDigest);
  });

  it('propagates filesystem errors other than missing files', () => {
    mkdirSync(join(runsDir, `${night}.jsonl`));
    expect(() => readNight(runsDir, night)).toThrow(expect.objectContaining({ code: 'EISDIR' }));
    const notDirectory = join(runsDir, 'file');
    writeFileSync(notDirectory, '');
    expect(() => readNight(notDirectory, night)).toThrow(expect.objectContaining({ code: 'ENOTDIR' }));
  });
});
