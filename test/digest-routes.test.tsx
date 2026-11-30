import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import type { RigConfig } from '../src/config.js';
import type { NightDigest } from '../src/digest/types.js';

const night = '2026-10-28';
const routes = ['/digest', '/api/digest'];
const emptyDigest: NightDigest = {
  rows: [], badLines: 0, counts: { ok: 0, retry: 0, fail: 0 },
};

// Deliberately not in job order. All fixture writes stay in a temporary directory.
const events = [
  { at: '2026-10-28T01:00:00+05:30', job: 'zeta-recovered', status: 'retry', owner: 'Zoe', error: 'upstream 503' },
  { at: '2026-10-28T01:10:00+05:30', job: 'zeta-recovered', status: 'retry', owner: 'Zoe' },
  { at: '2026-10-28T01:20:00+05:30', job: 'zeta-recovered', status: 'retry', owner: 'Zoe' },
  { at: '2026-10-28T01:30:00+05:30', job: 'zeta-recovered', status: 'ok', owner: null },
  { at: '2026-10-28T02:00:00-04:00', job: 'middle-failed', status: 'fail', owner: 'Mira', error: 'disk full' },
  { at: '2026-10-28T03:00:00+01:00', job: 'beta-retries', status: 'retry', owner: 'Bea' },
  { at: '2026-10-28T03:10:00+01:00', job: 'beta-retries', status: 'retry', owner: 'Bea' },
  { at: '2026-10-28T03:20:00+01:00', job: 'beta-retries', status: 'ok', owner: 'Bea' },
  { at: '2026-10-28T04:00:00-04:00', job: 'alpha-quiet', status: 'ok', owner: 'Ada' },
];

const expectedDigest: NightDigest = {
  rows: [
    {
      job: 'alpha-quiet', owner: 'Ada', runs: 1, retries: 0, lastStatus: 'ok', lastError: null,
      firstAt: '2026-10-28T04:00:00-04:00', lastAt: '2026-10-28T04:00:00-04:00',
    },
    {
      job: 'beta-retries', owner: 'Bea', runs: 3, retries: 2, lastStatus: 'ok', lastError: null,
      firstAt: '2026-10-28T03:00:00+01:00', lastAt: '2026-10-28T03:20:00+01:00',
    },
    {
      job: 'middle-failed', owner: 'Mira', runs: 1, retries: 0, lastStatus: 'fail', lastError: 'disk full',
      firstAt: '2026-10-28T02:00:00-04:00', lastAt: '2026-10-28T02:00:00-04:00',
    },
    {
      job: 'zeta-recovered', owner: null, runs: 4, retries: 3, lastStatus: 'ok', lastError: 'upstream 503',
      firstAt: '2026-10-28T01:00:00+05:30', lastAt: '2026-10-28T01:30:00+05:30',
    },
  ],
  badLines: 0,
  counts: { ok: 3, retry: 5, fail: 1 },
};

function text(html: string): string {
  return html.replace(/<[^>]*>/g, '')
    .replace(/&#x([\da-f]+);/gi, (_, value: string) => String.fromCodePoint(parseInt(value, 16)))
    .replace(/&#(\d+);/g, (_, value: string) => String.fromCodePoint(Number(value)))
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ').trim();
}

function tableRows(html: string) {
  return [...html.matchAll(/<tr\b[^>]*>[\s\S]*?<\/tr>/gi)]
    .map(([markup]) => ({
      markup,
      cells: [...markup.matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi)]
        .map(([, content]) => text(content)),
    }))
    .filter(({ markup }) => /<td\b/i.test(markup));
}

// Compare visible data without fixing column order, whitespace, or nested tags.
function expectRows(html: string, digest: NightDigest) {
  const rows = tableRows(html);
  expect(rows).toHaveLength(digest.rows.length);
  expect(rows.map(({ cells }) => cells.find((cell) => digest.rows.some((row) => row.job === cell))))
    .toEqual(digest.rows.map((row) => row.job));
  digest.rows.forEach((row, index) => {
    const remaining = [...rows[index].cells];
    for (const value of [row.job, row.owner ?? '—', String(row.runs), String(row.retries),
      row.lastStatus, row.lastError ?? '—', row.firstAt, row.lastAt]) {
      expect(remaining, `visible cells for ${row.job}`).toContain(value);
      remaining.splice(remaining.indexOf(value), 1);
    }
  });
}

describe('digest routes', () => {
  let tempDir: string;
  let config: RigConfig;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'rig-digest-routes-'));
    const runsDir = join(tempDir, 'runs');
    mkdirSync(runsDir);
    config = { adapter: 'shim', installed: '2026-10-29T14:06:00+01:00', beatEverySeconds: 60, runsDir };
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  function writeNight(lines: unknown[] = events) {
    writeFileSync(join(config.runsDir, `${night}.jsonl`), lines.map((event) => JSON.stringify(event)).join('\n'));
  }

  it('serves HTML and the full JSON digest with matching ordered rows and values', async () => {
    writeNight();
    const app = createApp(config);
    const page = await app.request(`/digest/${night}`);
    const api = await app.request(`/api/digest/${night}`);

    expect(page.status).toBe(200);
    expect(page.headers.get('content-type')).toContain('text/html');
    expect(api.status).toBe(200);
    expect(api.headers.get('content-type')).toContain('application/json');
    const digest: NightDigest = await api.json();
    expect(digest).toEqual(expectedDigest);
    const html = await page.text();
    expect(html.match(/<table\b/gi)).toHaveLength(1);
    expectRows(html, digest);
  });

  it('marks three retries and failures, but not two retries or a quiet job', async () => {
    writeNight();
    const response = await createApp(config).request(`/digest/${night}`);
    expect(response.status).toBe(200);
    const rows = tableRows(await response.text());
    for (const job of ['middle-failed', 'zeta-recovered']) {
      const row = rows.find(({ cells }) => cells.includes(job));
      expect(row).toBeDefined();
      expect(row!.markup).toMatch(/\bclass=["'][^"']*\bwarn\b[^"']*["']/);
    }
    for (const job of ['alpha-quiet', 'beta-retries']) {
      const row = rows.find(({ cells }) => cells.includes(job));
      expect(row).toBeDefined();
      expect(row!.markup).not.toMatch(/\bclass=["'][^"']*\bwarn\b[^"']*["']/);
    }
  });

  it.each(routes)('%s returns 404 for a missing night', async (route) => {
    // A populated neighbor proves that a missing night does not fall back to another file.
    writeNight();
    const response = await createApp(config).request(`${route}/2026-10-29`);
    expect(response.status).toBe(404);
    expect(await response.text()).not.toContain('zeta-recovered');
  });

  it('serves an existing empty night as HTML and an empty JSON digest', async () => {
    writeNight([]);
    const app = createApp(config);
    const page = await app.request(`/digest/${night}`);
    const api = await app.request(`/api/digest/${night}`);

    expect(page.status).toBe(200);
    expect(text(await page.text()).toLowerCase()).toContain('nothing ran');
    expect(api.status).toBe(200);
    expect(await api.json()).toEqual(emptyDigest);
  });

  it('keeps valid rows and event counts when a night includes a malformed line', async () => {
    writeFileSync(join(config.runsDir, `${night}.jsonl`), [
      JSON.stringify(events[0]), '{broken json', '',
      ...events.slice(1).map((event) => JSON.stringify(event)), '',
    ].join('\n'));
    const app = createApp(config);
    const page = await app.request(`/digest/${night}`);
    const api = await app.request(`/api/digest/${night}`);

    expect(page.status).toBe(200);
    expect(api.status).toBe(200);
    const digest: NightDigest = await api.json();
    expect(digest).toEqual({ ...expectedDigest, badLines: 1 });
    expectRows(await page.text(), digest);
  });

  it.each(routes)('%s rejects encoded traversal instead of reading outside runsDir', async (route) => {
    const secretJob = 'outside-runs-should-not-be-served';
    writeFileSync(join(tempDir, `${night}.jsonl`), JSON.stringify({ ...events[0], job: secretJob }));
    // Encoding the slash keeps .. in the route parameter instead of URL dot-segment normalization.
    const response = await createApp(config).request(`${route}/..%2F${night}`);
    expect([400, 404]).toContain(response.status);
    expect(await response.text()).not.toContain(secretJob);
  });
});
