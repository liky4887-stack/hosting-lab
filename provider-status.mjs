// Live monitor of Botkeep's PUBLIC service-status document.
//
// Source: https://status.botkeep.cloud/status.json — a JSON document the
// provider publishes for everyone. No account, key or login is involved, so
// this module never sees or stores a credential. It answers one question for
// the lab: "is the provider's own platform reporting trouble right now?"
//
// What it deliberately does NOT do: account-level telemetry (bot state, plan,
// usage, logs, backups). Botkeep's Privacy Policy (2026-12-07) documents
// scoped personal API keys with read-only permission per server/project, but
// no public endpoint documentation exists, so that path stays unconnected
// until an authorized, documented read-only grant exists.
//
// Freshness discipline: the document declares maxAgeSeconds. A snapshot older
// than that is STALE, a failed fetch leaves reachability 'failing', and a
// missing snapshot is 'no_data'. Stale/failing/missing is never shown as
// healthy; the last good snapshot is always shown with its age.
import { promises as fs } from 'node:fs';

const KNOWN_STATES = new Set(['operational', 'degraded', 'unavailable', 'unknown', 'retired']);
const SEVERITY = { unavailable: 3, degraded: 2, unknown: 1, operational: 0 };
const DEFAULT_URL = 'https://status.botkeep.cloud/status.json';
const MAX_COMPONENTS = 200;
const MAX_INCIDENTS = 50;

const isFiniteNumber = n => typeof n === 'number' && Number.isFinite(n);
const shortString = (v, max) => typeof v === 'string' && v.length <= max ? v : null;

// Validate one fetched document. Anything unrecognized is clamped to the
// conservative 'unknown' class rather than trusted; structurally invalid
// documents are rejected wholesale so a wrong response is never shown as status.
export function parseStatusDocument(body) {
  if (typeof body !== 'string' || body.length > 1024 * 1024) throw new Error('status document too large');
  let doc;
  try { doc = JSON.parse(body); }
  catch { throw new Error('status document is not JSON'); }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new Error('status document is not an object');
  if (!isFiniteNumber(doc.generatedAt) || doc.generatedAt <= 0) throw new Error('status document has no valid generatedAt');
  const maxAgeSeconds = isFiniteNumber(doc.maxAgeSeconds) && doc.maxAgeSeconds > 0 && doc.maxAgeSeconds <= 86400
    ? doc.maxAgeSeconds : 180;
  if (!Array.isArray(doc.components) || doc.components.length > MAX_COMPONENTS) throw new Error('status document components invalid');
  const components = doc.components.map((c, i) => {
    if (!c || typeof c !== 'object') throw new Error(`component ${i} invalid`);
    const id = shortString(c.id, 64);
    const name = shortString(c.nameEn, 120) ?? id;
    if (!id || !name) throw new Error(`component ${i} has no id/name`);
    return {
      id, name,
      scope: shortString(c.scope, 32) ?? 'unknown',
      status: KNOWN_STATES.has(c.status) ? c.status : 'unknown',
      latencyMs: isFiniteNumber(c.latencyMs) && c.latencyMs >= 0 ? Math.round(c.latencyMs) : null,
      checkedAt: isFiniteNumber(c.checkedAt) ? c.checkedAt : null,
    };
  });
  const incidents = (Array.isArray(doc.incidents) ? doc.incidents : []).slice(0, MAX_INCIDENTS)
    .filter(i => i && typeof i === 'object' && i.phase !== 'resolved')
    .map(i => ({
      title: shortString(i.title?.en, 200) ?? 'incident',
      phase: shortString(i.phase, 32) ?? 'unknown',
      impact: shortString(i.impact, 32) ?? 'unknown',
    }));
  const active = components.filter(c => c.status !== 'retired');
  const verified = active.filter(c => c.status !== 'unknown');
  // The provider's own summary stays "operational" while some components lack
  // verified data, so unverified components are counted separately instead of
  // dragging the overall score; they still never count as healthy.
  const overall = !verified.length ? 'unknown'
    : verified.reduce((worst, c) => SEVERITY[c.status] > SEVERITY[worst] ? c.status : worst, 'operational');
  return {
    generatedAt: doc.generatedAt,
    maxAgeSeconds,
    publicationFresh: doc.publicationFresh === true,
    components,
    incidents,
    overall,
    unverified: active.length - verified.length,
  };
}

export function createProviderStatus({
  file, url = DEFAULT_URL, fetchImpl, intervalMs = 120_000, minIntervalMs = 30_000, now = () => Date.now(),
}) {
  if (!file) throw new Error('provider status needs a persistence file');
  const doFetch = fetchImpl ?? (async u => {
    const res = await fetch(u, { signal: AbortSignal.timeout(8000), headers: { accept: 'application/json' } });
    if (!res.ok) throw new Error(`status fetch failed: HTTP ${res.status}`);
    return res.text();
  });
  let snapshot = null;        // last VALID parsed document (from fetch or disk)
  let lastFetch = null;       // { at: ms, ok: bool }
  let storageError = false;
  let timer = null;

  const persist = async () => {
    const payload = JSON.stringify({ version: 1, savedAt: new Date(now()).toISOString(), snapshot });
    try {
      await fs.writeFile(file, payload, { mode: 0o600 });
      storageError = false;
    } catch { storageError = true; }
  };

  async function checkNow() {
    // Coalesce: a manual refresh within minIntervalMs of the last attempt
    // (automatic or manual) reuses the current view instead of hitting the
    // provider again, so 'refresh now' cannot bypass the polling limit.
    if (lastFetch && now() - lastFetch.at < minIntervalMs) return view();
    try {
      const parsed = parseStatusDocument(await doFetch(url));
      snapshot = parsed;
      lastFetch = { at: now(), ok: true };
      await persist();
    } catch {
      lastFetch = { at: now(), ok: false };
    }
    return view();
  }

  function tick() {
    checkNow().finally(() => { timer = setTimeout(tick, intervalMs); timer.unref(); });
  }

  // The view recomputes freshness at read time, so a restored snapshot ages
  // out on its own even if no fetch has happened in this process.
  function view() {
    const ageMs = snapshot ? Math.max(0, now() - snapshot.generatedAt * 1000) : null;
    const fresh = snapshot ? ageMs <= snapshot.maxAgeSeconds * 1000 : false;
    return {
      source: { kind: 'public-status', url },
      state: !snapshot ? 'no_data' : !fresh ? 'stale' : snapshot.overall === 'operational' ? 'operational' : snapshot.overall,
      overall: snapshot?.overall ?? null,
      fresh,
      snapshotAgeMs: ageMs,
      generatedAt: snapshot ? new Date(snapshot.generatedAt * 1000).toISOString() : null,
      lastFetchOk: lastFetch?.ok ?? null,
      lastFetchAt: lastFetch ? new Date(lastFetch.at).toISOString() : null,
      minIntervalMs,
      publicationFresh: snapshot?.publicationFresh ?? null,
      unverified: snapshot?.unverified ?? 0,
      components: snapshot?.components ?? [],
      incidents: snapshot?.incidents ?? [],
      storageError,
    };
  }

  return {
    view,
    checkNow,
    async start() {
      try {
        const saved = JSON.parse(await fs.readFile(file, 'utf8'));
        if (saved?.version === 1 && saved.snapshot) {
          // Re-validate the persisted document through the same parser; a
          // hand-edited or corrupt file is discarded, never trusted.
          snapshot = parseStatusDocument(JSON.stringify(saved.snapshot));
        }
      } catch { snapshot = null; }
      if (intervalMs > 0) {
        checkNow().finally(() => { timer = setTimeout(tick, intervalMs); timer.unref(); });
      }
    },
    stop() { if (timer) clearTimeout(timer); },
  };
}
