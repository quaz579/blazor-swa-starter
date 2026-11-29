import { existsSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const dayMs = 24 * 60 * 60 * 1000;
const requestTimeoutMs = 30_000;

function itemId(item) {
  const id = item?.id ?? item?.Id;
  return typeof id === 'string' && id.trim() ? id : null;
}

function createdAtMs(item) {
  const value = item?.createdAt ?? item?.CreatedAt;
  return typeof value === 'string' ? Date.parse(value) : Number.NaN;
}

function validateRetentionDays(value) {
  const text = typeof value === 'number' ? String(value) : value;
  if (typeof text !== 'string' || !/^\d+$/.test(text)) {
    throw new Error('RETENTION_DAYS must be a positive integer');
  }
  const days = Number(text);
  if (!Number.isSafeInteger(days) || days < 1) {
    throw new Error('RETENTION_DAYS must be a positive integer');
  }
  return days;
}

function validateSiteUrl(value) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error('DEMO_SITE_URL is required');
  }
  let parsed;
  try {
    parsed = new URL(value.trim());
  } catch {
    throw new Error('DEMO_SITE_URL must be an absolute HTTP or HTTPS URL');
  }
  if (!['http:', 'https:'].includes(parsed.protocol) || !parsed.hostname) {
    throw new Error('DEMO_SITE_URL must be an absolute HTTP or HTTPS URL');
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error('DEMO_SITE_URL must not include credentials, a query, or a fragment');
  }
  return parsed.toString().replace(/\/+$/, '');
}

function inspectItems(items, nowMs, retentionDays) {
  const cutoffMs = nowMs - retentionDays * dayMs;
  const staleItems = [];
  let skipped = 0;
  let kept = 0;
  for (const item of items) {
    const id = itemId(item);
    const createdMs = createdAtMs(item);
    if (id === null || !Number.isFinite(createdMs) || new Date(createdMs).getUTCFullYear() === 1) {
      skipped += 1;
    } else if (createdMs < cutoffMs) {
      staleItems.push(item);
    } else {
      kept += 1;
    }
  }
  return { staleItems, skipped, kept };
}

export function selectStaleItems(items, nowMs, retentionDays) {
  if (!Array.isArray(items)) throw new TypeError('items must be an array');
  if (!Number.isFinite(nowMs)) throw new TypeError('nowMs must be a finite number');
  const days = validateRetentionDays(retentionDays);
  return inspectItems(items, nowMs, days).staleItems;
}

function requestFailureReason(error) {
  if (error?.name === 'TimeoutError' || error?.name === 'AbortError') return 'request timed out';
  return 'request failed';
}

export async function run(env = process.env, options = {}) {
  const fetchImpl = options.fetchImpl ?? fetch;
  const log = options.log ?? console.log;
  const errorLog = options.error ?? console.error;
  const nowMs = typeof options.now === 'function' ? options.now() : options.now ?? Date.now();
  const dryRun = String(env.DRY_RUN ?? '').trim().toLowerCase() === 'true';
  const result = {
    total: 0,
    deleted: 0,
    skipped: 0,
    kept: 0,
    failures: 0,
    wouldDelete: 0,
    dryRun,
    exitCode: 0,
  };

  const fail = message => {
    result.failures += 1;
    errorLog(`Demo item cleanup: ${message}`);
  };
  const finish = () => {
    result.exitCode = result.failures === 0 ? 0 : 1;
    const dryRunSummary = dryRun ? ` dry_run=true would_delete=${result.wouldDelete}` : '';
    log(`Demo item cleanup: total=${result.total} deleted=${result.deleted} skipped=${result.skipped} kept=${result.kept} failures=${result.failures}${dryRunSummary}`);
    return result;
  };

  let baseUrl;
  let retentionDays;
  try {
    baseUrl = validateSiteUrl(env.DEMO_SITE_URL);
    retentionDays = validateRetentionDays(env.RETENTION_DAYS ?? '14');
    if (!Number.isFinite(nowMs)) throw new Error('Current time must be finite');
  } catch (error) {
    fail(`Invalid configuration: ${error.message}`);
    return finish();
  }

  let response;
  try {
    response = await fetchImpl(`${baseUrl}/api/items`, { signal: AbortSignal.timeout(requestTimeoutMs) });
  } catch (error) {
    fail(`GET request failed (${requestFailureReason(error)})`);
    return finish();
  }
  if (!response.ok) {
    fail(`GET failed (HTTP ${response.status})`);
    return finish();
  }

  let items;
  try {
    items = await response.json();
  } catch {
    fail('GET response was not valid JSON');
    return finish();
  }
  if (!Array.isArray(items)) {
    fail('GET response was not a JSON array');
    return finish();
  }

  result.total = items.length;
  const { staleItems, skipped, kept } = inspectItems(items, nowMs, retentionDays);
  result.skipped = skipped;
  result.kept = kept;
  result.wouldDelete = staleItems.length;

  if (dryRun) {
    for (const item of staleItems) log(`Would delete item ${JSON.stringify(itemId(item))}`);
    return finish();
  }

  for (const item of staleItems) {
    const id = itemId(item);
    try {
      const deleteResponse = await fetchImpl(`${baseUrl}/api/items/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        signal: AbortSignal.timeout(requestTimeoutMs),
      });
      if (deleteResponse.status === 404) continue;
      if (!deleteResponse.ok) {
        fail(`DELETE failed for item ${JSON.stringify(id)} (HTTP ${deleteResponse.status})`);
        continue;
      }
      result.deleted += 1;
    } catch (error) {
      fail(`DELETE failed for item ${JSON.stringify(id)} (${requestFailureReason(error)})`);
    }
  }

  return finish();
}

if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = await run();
  process.exitCode = result.exitCode;
}
