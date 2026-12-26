// Owner-only, read-only view of where the data is: /flow?company=fiaid&c=<collection>&q=<text>
import { loadShardData, isShardConfigured } from './pool-db.mjs';
import { listSourceIds, withSource } from './mariadb-sources.mjs';
import { stageCounts, stageKey } from './mariadb-bridge.mjs';
import { botStatus } from './mariadb-bot.mjs';
import { getErpLink, daysLeft } from './erp.mjs';

const esc = (v) => String(v ?? '').replace(/[&<>"]/g, (c) => '&#' + c.charCodeAt(0) + ';');
const table = (head, rows) => '<div style="overflow-x:auto"><table><tr>' + head.map((h) => '<th>' + h + '</th>').join('')
  + '</tr>' + rows.map((r) => '<tr>' + r.map((x) => '<td>' + esc(x) + '</td>').join('') + '</tr>').join('') + '</table></div>';
const SECRET = /secret|passw|token|api_?key|credential|hash/i;
const redact = (t) => {
  try { return JSON.stringify(JSON.parse(t), (k, v) => (SECRET.test(k) ? '***' : v)); } catch { return '(unreadable)'; }
};
const short = (e) => 'ERROR ' + String(e.code || e.message || e).slice(0, 80);

export async function flowPage(params) {
  const cid = /^[a-z0-9-]{1,40}$/.test(params.get('company') || '') ? params.get('company') : 'fiaid';
  const col = params.get('c') || '', q = (params.get('q') || '').toLowerCase(), found = [], names = new Set();

  let erp;
  try {
    const l = await getErpLink(cid);
    const d = daysLeft(l?.trial_end_date || l?.trialEndDate);
    erp = l ? 'linked (saved settings), trial days left: ' + (d ?? 'no end date saved') : 'not linked';
  } catch (e) { erp = short(e); }

  const maria = await Promise.all(listSourceIds().map(async (id) => {
    const s = await stageCounts(id, { tenant: cid });
    s.collections.forEach((x) => names.add(x.collection));
    if (col && !s.error) {
      try {
        const [rows] = await withSource(id, (conn) => conn.query(
          'SELECT id, doc FROM stage_docs WHERE collection=? LIMIT 200', [stageKey(cid, col)]));
        rows.forEach((r) => found.push(['mariadb ' + id, r.id, r.doc]));
      } catch (e) { found.push(['mariadb ' + id, '-', short(e)]); }
    }
    return [id, s.error ? '-' : s.total, s.error || 'ok'];
  }));

  const stores = await Promise.all([1, 2, 3, 4, 5].map(async (n) => {
    const name = 'store-' + n;
    if (!isShardConfigured(n, cid)) return [name, '-', 'not configured'];
    try {
      const all = (await loadShardData(n, cid, 1)).collections;
      Object.keys(all).forEach((k) => names.add(k));
      (all[col] || []).forEach((d) => found.push([name, d.id, JSON.stringify(d)]));
      return [name, Object.values(all).reduce((a, x) => a + x.length, 0), 'ok'];
    } catch (e) { return [name, '-', short(e)]; }
  }));

  const bot = botStatus();
  const clean = found.map(([w, id, t]) => [w, id, t.startsWith('ERROR ') ? t : redact(t)]);
  const shown = clean.filter((r) => r.join(' ').toLowerCase().includes(q));
  const links = [...names].sort().map((k) => '<a href="?company=' + cid + '&c=' + encodeURIComponent(k) + '">' + esc(k) + '</a>');

  return '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
    + '<title>Data flow</title><style>body{font:15px system-ui;margin:16px}table{border-collapse:collapse;width:100%}'
    + 'td,th{border:1px solid #ddd;padding:6px;text-align:left;vertical-align:top;word-break:break-word}'
    + 'a{display:inline-block;margin:4px 10px 4px 0}</style>'
    + '<h2>Data flow: ' + cid + '</h2><p>' + new Date().toISOString() + ' - reload to refresh</p>'
    + '<h3>1. ERPNext</h3><p>' + esc(erp) + '</p>'
    + '<h3>2. MariaDB (waiting to move)</h3>' + table(['source', 'rows', 'state'], maria)
    + '<h3>3. Supabase</h3>' + table(['store', 'rows', 'state'], stores)
    + '<h3>4. Bots</h3><p>mariadb-bot: ' + (bot.running ? 'running' : 'not running in this process')
    + ', last run: ' + esc(bot.lastTick?.at || 'none') + '</p><p>sync-bot: '
    + (process.env.SYNC_BOT_DISABLE === '1' ? 'disabled' : 'enabled at startup (last run not tracked)') + '</p>'
    + '<h3>5. Records</h3><p>' + links.join('') + '</p>'
    + (col ? '<form><input type="hidden" name="company" value="' + cid + '"><input type="hidden" name="c" value="' + esc(col) + '">'
      + '<input name="q" value="' + esc(q) + '" placeholder="search"> <button>search</button></form><p>' + esc(col) + ': '
      + shown.length + ' rows (first 100 shown)</p>' + table(['where', 'id', 'data'], shown.slice(0, 100)) : '');
}
