// Owner UI: the company list, and one page per company with everything on it.
import { flowPage } from './flow.mjs';
import { poolForTenant, loadShardData } from './pool-db.mjs';

const esc = (v) => String(v ?? '').replace(/[&<>"]/g, (c) => '&#' + c.charCodeAt(0) + ';');
const CSS = '<style>body{font:15px system-ui;margin:16px;background:#f4f5f6}input{font:inherit;padding:8px;width:100%;'
  + 'box-sizing:border-box}button,.card{font:inherit;padding:10px 14px;border:1px solid #ddd;border-radius:10px;'
  + 'background:#fff}.card{display:block;margin:10px 0}details{background:#fff;padding:10px;margin:8px 0}</style>';
const field = (name, label, type = 'text', value = '') => '<p><label>' + label + '<br><input name="' + name
  + '" type="' + type + '" value="' + esc(value) + '" autocomplete="off"></label></p>';
const form = (title, action, fields, button) => '<details><summary>' + title + '</summary><form method="post" action="'
  + action + '">' + fields.join('') + '<button>' + button + '</button></form></details>';
const logout = '<form method="post" action="/session/logout"><button>Log out</button></form>';

export function companiesPage(list) {
  return '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
    + '<title>Companies</title>' + CSS + '<h2>Companies</h2>'
    + list.map((c) => '<a class="card" href="/companies/' + esc(c.id) + '">' + esc(c.name) + '</a>').join('')
    + form('Add a company', '/companies', [field('id', 'ID (latin)'), field('name', 'Name')], 'Create') + logout;
}

export async function homePage(cid, params) {
  params.set('company', cid);
  const base = '/companies/' + cid, stores = poolForTenant(cid)?.stores || {};
  const fields = () => [field('host', 'Host'), field('port', 'Port', 'number', '5432'), field('user', 'User'),
    field('password', 'Password', 'password'), field('db', 'Database', 'text', 'postgres')];
  const accounts = [1, 2, 3, 4, 5].map((n) => (stores[n]
    ? form('Replace Supabase store-' + n + ' (now: ' + esc(stores[n].host) + ')', base + '/store/' + n + '/replace', fields(), 'Copy data and switch')
    : form('Connect Supabase store-' + n, base + '/store/' + n + '/save', fields(), 'Save'))).join('');
  const notes = ['notice', 'err'].map((k) => (params.get(k) ? '<p class="card">' + (k === 'err' ? 'ERROR: ' : '')
    + esc(params.get(k)) + '</p>' : '')).join('');
  const top = CSS + '<p><a href="/">&larr; Companies</a></p>' + notes;
  return (await flowPage(params)).replace('</style>', () => '</style>' + top)
    + '<h3>6. Actions</h3><form method="post" action="' + base + '/erp/sync"><button>Sync ERPNext now</button></form>'
    + '<p><a class="card" href="/flow/backup?company=' + cid + '">Download Supabase backup (secrets hidden)</a></p>'
    + '<h3>7. Accounts</h3><p>Download a backup first, do not edit data during a copy, and keep the old account until'
    + ' the counts match. The old account must still be reachable.</p>' + accounts
    + form('Replace Redis', base + '/redis/save', [field('redis_url', 'Redis URL', 'password')], 'Save')
    + form('Replace site host', base + '/site/save', [field('site_url', 'Site URL')], 'Save')
    + form('Replace ERPNext site', base + '/erp/link', [field('site_url', 'Site URL'), field('api_key', 'API key'),
      field('api_secret', 'API secret', 'password'), field('trial_end_date', 'Trial end date', 'date')], 'Save link')
    + '<p>A new ERPNext site starts empty: restore your Frappe backup into it first. The rig website also has its own'
    + ' ERPNext address and keys in Cloudflare.</p>' + logout;
}

export async function backupJson(params) {
  const cid = /^[a-z0-9-]{1,40}$/.test(params.get('company') || '') ? params.get('company') : 'fiaid';
  const stores = {};
  // Any failing store throws, so a partial file is never offered as a backup.
  for (const n of [1, 2, 3, 4, 5]) stores['store-' + n] = (await loadShardData(n, cid, 1)).collections;
  const hide = (k, v) => (/secret|passw|token|api_?key|credential|hash/i.test(k) ? '***' : v);
  return JSON.stringify({ company: cid, at: new Date().toISOString(), stores }, hide);
}
