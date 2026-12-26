// The one owner page: data flow, account replacement and backup.
import { flowPage } from './flow.mjs';
import { poolForTenant, loadShardData } from './pool-db.mjs';

const esc = (v) => String(v ?? '').replace(/[&<>"]/g, (c) => '&#' + c.charCodeAt(0) + ';');
const field = (name, label, type = 'text', value = '') => '<p><label>' + label + '<br><input name="' + name
  + '" type="' + type + '" value="' + esc(value) + '" autocomplete="off"></label></p>';
const form = (title, action, fields, button) => '<details><summary>' + title + '</summary><form method="post" action="'
  + action + '">' + fields.join('') + '<button>' + button + '</button></form></details>';

export async function homePage(params) {
  const cid = /^[a-z0-9-]{1,40}$/.test(params.get('company') || '') ? params.get('company') : 'fiaid';
  const base = '/companies/' + cid, stores = poolForTenant(cid)?.stores || {};
  const replace = [1, 2, 3, 4, 5].map((n) => form('Replace Supabase store-' + n + ' (now: ' + esc(stores[n]?.host || 'none')
    + ')', base + '/store/' + n + '/replace', [field('host', 'New host'), field('port', 'Port', 'number', '5432'),
    field('user', 'User'), field('password', 'Password', 'password'), field('db', 'Database', 'text', 'postgres')],
    'Copy data and switch')).join('');
  return await flowPage(params)
    + '<h3>6. Backup</h3><p><a href="/flow/backup?company=' + cid + '">Download all Supabase records</a>'
    + ' (passwords and keys are hidden)</p>'
    + '<h3>7. Replace an account</h3><p>Download a backup first, do not edit data during a copy, and keep the old'
    + ' account until the counts match. The old account must still be reachable.</p>' + replace
    + form('Replace Redis', base + '/redis/save', [field('redis_url', 'Redis URL', 'password')], 'Save')
    + form('Replace ERPNext site', base + '/erp/link', [field('site_url', 'Site URL'), field('api_key', 'API key'),
      field('api_secret', 'API secret', 'password'), field('trial_end_date', 'Trial end date', 'date')], 'Save link')
    + '<p>A new ERPNext site starts empty: restore your Frappe backup into it first. The rig website also has its own'
    + ' ERPNext address and keys in Cloudflare.</p><p><a href="/classic">Old dashboard</a></p>';
}

export async function backupJson(params) {
  const cid = /^[a-z0-9-]{1,40}$/.test(params.get('company') || '') ? params.get('company') : 'fiaid';
  const stores = {};
  // Any failing store throws, so a partial file is never offered as a backup.
  for (const n of [1, 2, 3, 4, 5]) stores['store-' + n] = (await loadShardData(n, cid, 1)).collections;
  const hide = (k, v) => (/secret|passw|token|api_?key|credential|hash/i.test(k) ? '***' : v);
  return JSON.stringify({ company: cid, at: new Date().toISOString(), stores }, hide);
}
