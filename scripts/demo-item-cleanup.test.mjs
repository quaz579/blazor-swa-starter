import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { run, selectStaleItems } from './demo-item-cleanup.mjs';

const dayMs = 24 * 60 * 60 * 1000;
const nowMs = Date.parse('2026-11-29T12:00:00.000Z');

test('SelectStaleItems_ValidOldItem_ReturnsOnlyOldItems', () => {
  const items = [
    { Id: 'old-upper', CreatedAt: new Date(nowMs - 15 * dayMs).toISOString() },
    { id: 'old-lower', createdAt: new Date(nowMs - 15 * dayMs).toISOString() },
    { Id: 'new', CreatedAt: new Date(nowMs - 2 * dayMs).toISOString() },
    { Id: 'missing-date' },
    { Id: 'invalid-date', CreatedAt: 'not-a-date' },
    { CreatedAt: new Date(nowMs - 15 * dayMs).toISOString() },
    { Id: '', CreatedAt: new Date(nowMs - 15 * dayMs).toISOString() },
  ];

  assert.deepEqual(selectStaleItems(items, nowMs, 14).map(item => item.Id ?? item.id), ['old-upper', 'old-lower']);
});

test('SelectStaleItems_ItemExactlyAtCutoff_KeepsItem', () => {
  const item = { Id: 'boundary', CreatedAt: new Date(nowMs - 14 * dayMs).toISOString() };

  assert.deepEqual(selectStaleItems([item], nowMs, 14), []);
});

test('Run_YearOneCreatedAtWithOffset_SkipsItemWithoutDeleting', async () => {
  const deleteIds = [];
  const items = [{ Id: 'year-one-offset', CreatedAt: '0001-01-01T00:00:00+00:00' }];
  const result = await run({ DEMO_SITE_URL: 'http://example.test', RETENTION_DAYS: '14' }, {
    now: nowMs,
    fetchImpl: async (_url, options) => {
      if (options.method === 'DELETE') deleteIds.push(options.method);
      return { ok: true, async json() { return items; } };
    },
    log() {},
    error() {},
  });

  assert.equal(result.skipped, 1);
  assert.equal(result.wouldDelete, 0);
  assert.equal(result.deleted, 0);
  assert.deepEqual(deleteIds, []);
});

test('Run_YearOneCreatedAtWithZuluTimezone_SkipsItemWithoutDeleting', async () => {
  const deleteIds = [];
  const items = [{ Id: 'year-one-zulu', CreatedAt: '0001-01-01T00:00:00Z' }];
  const result = await run({ DEMO_SITE_URL: 'http://example.test', RETENTION_DAYS: '14' }, {
    now: nowMs,
    fetchImpl: async (_url, options) => {
      if (options.method === 'DELETE') deleteIds.push(options.method);
      return { ok: true, async json() { return items; } };
    },
    log() {},
    error() {},
  });

  assert.equal(result.skipped, 1);
  assert.equal(result.wouldDelete, 0);
  assert.equal(result.deleted, 0);
  assert.deepEqual(deleteIds, []);
});

test('SelectStaleItems_RetentionDaysChangesCutoff_SelectsByParameter', () => {
  const item = { Id: 'five-days-old', CreatedAt: new Date(nowMs - 5 * dayMs).toISOString() };

  assert.deepEqual(selectStaleItems([item], nowMs, 4), [item]);
  assert.deepEqual(selectStaleItems([item], nowMs, 6), []);
});

test('Run_StaleItemsAndDeleteResponses_DeletesOnlyStaleAndReportsFailure', async () => {
  const deleteIds = [];
  const items = [
    { Id: 'deleted', CreatedAt: new Date(nowMs - 15 * dayMs).toISOString() },
    { Id: 'gone', CreatedAt: new Date(nowMs - 15 * dayMs).toISOString() },
    { Id: 'failed', CreatedAt: new Date(nowMs - 15 * dayMs).toISOString() },
    { Id: 'recent', CreatedAt: new Date(nowMs - 2 * dayMs).toISOString() },
    { Id: 'missing-date' },
  ];
  const server = createServer((request, response) => {
    if (request.method === 'GET' && request.url === '/api/items') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify(items));
      return;
    }
    if (request.method === 'DELETE' && request.url.startsWith('/api/items/')) {
      const id = decodeURIComponent(request.url.slice('/api/items/'.length));
      deleteIds.push(id);
      if (id === 'gone') {
        response.writeHead(404);
        response.end();
        return;
      }
      if (id === 'failed') {
        response.writeHead(503);
        response.end();
        return;
      }
      response.writeHead(204);
      response.end();
      return;
    }
    response.writeHead(404);
    response.end();
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });

  try {
    const address = server.address();
    const result = await run({ DEMO_SITE_URL: `http://127.0.0.1:${address.port}/`, RETENTION_DAYS: '14' }, {
      now: nowMs,
      log() {},
      error() {},
    });

    assert.deepEqual(deleteIds, ['deleted', 'gone', 'failed']);
    assert.equal(result.total, 5);
    assert.equal(result.deleted, 1);
    assert.equal(result.skipped, 1);
    assert.equal(result.kept, 1);
    assert.equal(result.failures, 1);
    assert.equal(result.exitCode, 1);
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
