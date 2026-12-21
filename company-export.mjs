import { RIG_DOCTYPES } from './rig-platform.mjs';
import { SYNC_DOCTYPES } from './erp.mjs';
import { unifiedList } from './mariadb-bot.mjs';

const SOURCES = [
  ...SYNC_DOCTYPES.map((d) => ({ doctype: d.doctype, collection: d.collection })),
  ...RIG_DOCTYPES,
];

function csvCell(value) {
  if (value === null || value === undefined) return '';
  const s = typeof value === 'object' ? JSON.stringify(value) : String(value);
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

export async function buildCompanyCsv(cid) {
  const out = [];
  for (const src of SOURCES) {
    const { rows } = await unifiedList(src.collection, { tenant: cid, limit: 200000, offset: 0 });
    const cols = new Set(['doctype', 'collection', 'id']);
    for (const r of rows) for (const k of Object.keys(r)) cols.add(k);
    const header = [...cols];
    out.push(`# ${src.doctype} -> ${src.collection}`);
    out.push(header.map(csvCell).join(','));
    for (const r of rows) {
      out.push(header.map((h) => {
        if (h === 'doctype') return csvCell(src.doctype);
        if (h === 'collection') return csvCell(src.collection);
        return csvCell(r[h]);
      }).join(','));
    }
    out.push('');
  }
  return out.join('\n');
}

export async function pushCompanyCsvToGitHub(cid, csv) {
  const token = process.env.GITHUB_EXPORT_TOKEN;
  if (!token) throw new Error('GITHUB_EXPORT_TOKEN is not set');

  let repo = process.env.GITHUB_EXPORT_REPO || '';
  const map = process.env.COMPANY_EXPORT_REPOS || '';
  for (const pair of map.split(',').map((x) => x.trim()).filter(Boolean)) {
    const [k, v] = pair.split('=');
    if (k === cid) repo = v;
  }
  if (!repo) throw new Error('No GITHUB_EXPORT_REPO / COMPANY_EXPORT_REPOS mapping for ' + cid);

  const [owner, name] = repo.split('/');
  if (!owner || !name) throw new Error('Repo must be owner/repo');
  const branch = process.env.GITHUB_EXPORT_BRANCH || 'main';
  const filePath = `exports/${cid}/latest.csv`;
  const api = `https://api.github.com/repos/${owner}/${name}/contents/${filePath}`;
  const headers = {
    authorization: `Bearer ${token}`,
    accept: 'application/vnd.github+json',
    'x-github-api-version': '2022-11-28',
    'content-type': 'application/json',
  };

  let sha;
  let currentContent = null;
  let r = await fetch(`${api}?ref=${encodeURIComponent(branch)}`, { headers });
  if (r.ok) {
    const j = await r.json();
    sha = j.sha;
    if (j.content && j.encoding === "base64") {
      try { currentContent = Buffer.from(j.content, "base64").toString("utf8"); } catch {}
    }
  } else if (r.status !== 404) {
    throw new Error('GitHub GET failed: ' + r.status);
  }
  if (currentContent === csv) {
    return { ok: true, skipped: 'unchanged', sha };
  }

  const body = {
    message: `chore(export): refresh ${cid} CSV`,
    content: Buffer.from(csv, 'utf8').toString('base64'),
    branch,
  };
  if (sha) body.sha = sha;

  r = await fetch(api, { method: 'PUT', headers, body: JSON.stringify(body) });
  if (!r.ok) throw new Error('GitHub PUT failed: ' + r.status + ' ' + (await r.text()).slice(0, 300));
  return r.json();
}
