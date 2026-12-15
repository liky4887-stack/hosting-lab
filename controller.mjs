// Read-only monitoring of the lab. The journal contains results and a cursor,
// not work orders, credentials, binding addresses, or copies of tenant data.
import { promises as fs } from 'node:fs';

export function createController({ file, write, slots, scope, probe, intervalMs, afterStep }) {
  let state = { version: 1, last_completed: null, pending: null, completed_count: 0 };
  let storageError = false;
  let scanError = false;
  let resumedFrom = null;
  let topology = null;
  let completedThisProcess = false;
  const persist = async next => {
    try { await write(file, next); }
    catch (e) { storageError = true; throw e; }
    state = next;
    storageError = false;
  };
  const validResults = results => Array.isArray(results) && results.length <= slots.length &&
    results.every((r, i) => r?.slot === slots[i] && Number.isFinite(Date.parse(r.checked_at)) &&
      ['ok', 'degraded', 'not_configured'].includes(r.health) &&
      [r.checked, r.failed].every(n => Number.isSafeInteger(n) && n >= 0) && r.failed <= r.checked &&
      (r.generation === null || (Number.isSafeInteger(r.generation) && r.generation > 0)));
  const validScan = scan => typeof scan?.topology === 'string' && /^[a-f0-9]{64}$/.test(scan.topology) &&
    Number.isFinite(Date.parse(scan.started_at)) && validResults(scan.results);
  async function sweep() {
    const current = await scope();
    topology = current.topology;
    const continuing = state.pending?.topology === current.topology;
    if (!continuing) {
      await persist({ ...state, pending: { topology: current.topology, started_at: new Date().toISOString(), results: [] } });
    }
    for (let i = state.pending.results.length; i < slots.length; i++) {
      const result = { slot: slots[i], ...await probe(slots[i], current), checked_at: new Date().toISOString() };
      await persist({ ...state, pending: { ...state.pending, results: [...state.pending.results, result] } });
      if (afterStep) await afterStep();
    }
    // A reconfiguration during a sweep makes that sweep obsolete. Do not
    // advertise it as current or resume it on the next sweep's topology.
    topology = (await scope()).topology;
    if (topology !== current.topology) {
      await persist({ ...state, pending: null });
      return;
    }
    await persist({ ...state, completed_count: state.completed_count + 1, pending: null,
      last_completed: { ...state.pending, finished_at: new Date().toISOString() } });
    completedThisProcess = true;
  }
  async function tick() {
    try { await sweep(); scanError = false; }
    catch { scanError = true; }
    finally { setTimeout(tick, intervalMs).unref(); }
  }
  const publicScan = scan => scan ? {
    started_at: scan.started_at, finished_at: scan.finished_at, results: scan.results.map(r => ({
      slot: r.slot, health: r.health, checked: r.checked, failed: r.failed, checked_at: r.checked_at, generation: r.generation,
    })),
  } : null;
  return {
    async start() {
      try {
        const saved = JSON.parse(await fs.readFile(file, 'utf8'));
        if (saved.version !== 1 || !Number.isSafeInteger(saved.completed_count) || saved.completed_count < 0 ||
            !(saved.pending === null || validScan(saved.pending)) ||
            !(saved.last_completed === null || (validScan(saved.last_completed) &&
              saved.last_completed.results.length === slots.length && Number.isFinite(Date.parse(saved.last_completed.finished_at))))) {
          throw new Error('Invalid monitoring journal');
        }
        state = saved;
      } catch (e) { if (e.code !== 'ENOENT') storageError = true; }
      if (state.pending?.results.length) {
        try {
          if (state.pending.topology === (await scope()).topology) resumedFrom = state.pending.results.length;
        } catch { scanError = true; }
      }
      void tick();
    },
    // Readiness probe support: does the last completed sweep describe the
    // topology as it is right now? Answers a boolean; the hash stays internal.
    async matchesLiveTopology() {
      if (!state.last_completed) return false;
      try { return state.last_completed.topology === (await scope()).topology; }
      catch { return false; }
    },
    status() {
      return {
        mode: 'local-simulation', interval_ms: intervalMs, completed_count: state.completed_count,
        completed_this_process: completedThisProcess,
        last_matches_topology: Boolean(topology && state.last_completed?.topology === topology),
        resumed_from: resumedFrom, storage_error: storageError, scan_error: scanError,
        last_completed: publicScan(state.last_completed), current_scan: publicScan(state.pending),
      };
    },
  };
}
