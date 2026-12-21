import { addSources } from './mariadb-sources.mjs';
import { ringInfo, unifiedPut, unifiedGet, unifiedList, unifiedDelete, unifiedStats, botStatus, botTick, startBot, stopBot } from './mariadb-bot.mjs';

function json(res, code, obj) {
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
  return true;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => {
      data += c;
      if (data.length > 10 * 1024 * 1024) { req.destroy(); reject(new Error('body too large')); }
    });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

export async function handleBotRoutes(req, res, url, ctx) {
  const p = url.pathname;

  if (p === '/api/bridge/unified/ring' && req.method === 'GET') {
    if (!ctx?.owner) return json(res, 401, { error: 'unauthorized' });
    return json(res, 200, ringInfo());
  }

  if (p === '/api/bridge/unified/stats' && req.method === 'GET') {
    if (!ctx?.owner) return json(res, 401, { error: 'unauthorized' });
    return json(res, 200, await unifiedStats());
  }

  if (p === '/api/bridge/unified/put' && req.method === 'POST') {
    if (!ctx?.owner) return json(res, 401, { error: 'unauthorized' });
    let body = {};
    try { body = JSON.parse((await readBody(req)) || '{}'); } catch { return json(res, 400, { error: 'bad json' }); }
    const collection = String(body.collection || '').trim();
    if (!/^[a-zA-Z0-9_]{1,120}$/.test(collection)) return json(res, 400, { error: 'bad collection' });
    const doc = body.doc && typeof body.doc === 'object' ? body.doc : null;
    if (!doc) return json(res, 400, { error: 'doc required' });
    try {
      const r = await unifiedPut(collection, doc, { mirrorToSupabase: body.mirror !== false });
      return json(res, 200, r);
    } catch (e) {
      return json(res, 500, { error: String(e.message || e).slice(0, 200) });
    }
  }

  if (p === '/api/bridge/unified/get' && req.method === 'GET') {
    if (!ctx?.owner) return json(res, 401, { error: 'unauthorized' });
    const collection = url.searchParams.get('collection') || '';
    const id = url.searchParams.get('id') || '';
    if (!collection || !id) return json(res, 400, { error: 'collection+id required' });
    const r = await unifiedGet(collection, id);
    if (!r) return json(res, 404, { error: 'not found' });
    return json(res, 200, r);
  }

  if (p === '/api/bridge/unified/list' && req.method === 'GET') {
    if (!ctx?.owner) return json(res, 401, { error: 'unauthorized' });
    const collection = url.searchParams.get('collection') || '';
    if (!collection) return json(res, 400, { error: 'collection required' });
    const limit = Math.min(1000, Math.max(1, Number(url.searchParams.get('limit') || 200)));
    const offset = Math.max(0, Number(url.searchParams.get('offset') || 0));
    return json(res, 200, await unifiedList(collection, { limit, offset }));
  }

  if (p === '/api/bridge/unified/delete' && (req.method === 'DELETE' || req.method === 'POST')) {
    if (!ctx?.owner) return json(res, 401, { error: 'unauthorized' });
    const collection = url.searchParams.get('collection') || '';
    const id = url.searchParams.get('id') || '';
    if (!collection || !id) return json(res, 400, { error: 'collection+id required' });
    return json(res, 200, await unifiedDelete(collection, id));
  }

  if (p === '/api/bridge/bot/status' && req.method === 'GET') {
    if (!ctx?.owner) return json(res, 401, { error: 'unauthorized' });
    return json(res, 200, botStatus());
  }
  if (p === '/api/bridge/bot/tick' && req.method === 'POST') {
    if (!ctx?.owner) return json(res, 401, { error: 'unauthorized' });
    return json(res, 200, await botTick());
  }
  if (p === '/api/bridge/bot/start' && req.method === 'POST') {
    if (!ctx?.owner) return json(res, 401, { error: 'unauthorized' });
    return json(res, 200, startBot());
  }
  if (p === '/api/bridge/bot/stop' && req.method === 'POST') {
    if (!ctx?.owner) return json(res, 401, { error: 'unauthorized' });
    return json(res, 200, stopBot());
  }

  if (p === '/api/bridge/mariadb/sources' && req.method === 'POST') {
    if (!ctx?.owner) return json(res, 401, { error: 'unauthorized' });
    let body = {};
    try { body = JSON.parse((await readBody(req)) || '{}'); } catch { return json(res, 400, { error: 'bad json' }); }
    const sources = body.sources || body;
    if (!sources || typeof sources !== 'object') return json(res, 400, { error: 'sources object required' });
    const ids = addSources(sources);
    return json(res, 200, { ok: true, sources: ids });
  }

  return false;
}
