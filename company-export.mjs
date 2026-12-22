import { RIG_DOCTYPES } from './rig-platform.mjs';
import { SYNC_DOCTYPES } from './erp.mjs';
import { unifiedList } from './mariadb-bot.mjs';
import { boundTenant, statelessRuntime } from './stateless-runtime.mjs';
import { privateCollection } from './rig-private-coverage.mjs';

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
  boundTenant(cid);
  const out = [];
  for (const src of SOURCES) {
    if (privateCollection(src.collection)) continue;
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

function parsePairs(raw) {
  const out = [];
  for (const part of String(raw || '').split(',')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const idx = trimmed.indexOf('=');
    if (idx === -1) continue;
    out.push([trimmed.slice(0, idx).trim(), trimmed.slice(idx + 1).trim()]);
  }
  return out;
}

function repoForCid(cid) {
  const hit = parsePairs(process.env.COMPANY_EXPORT_REPOS || '').find(([k]) => k === cid);
  if (hit) return hit[1];
  return process.env.GITHUB_EXPORT_REPO || 'liky4887-stack/hosting-lab';
}

function branchForCid(cid) {
  const hit = parsePairs(process.env.COMPANY_EXPORT_BRANCHES || '').find(([k]) => k === cid);
  if (hit) return hit[1];
  return `exports/${cid}`;
}

function extraReposForCid(cid) {
  return parsePairs(process.env.EXTRA_EXPORT_REPOS || '').filter(([k]) => k === cid).map(([, v]) => v);
}

function extraBranchForCid(cid) {
  const hit = parsePairs(process.env.EXTRA_EXPORT_BRANCHES || '').find(([k]) => k === cid);
  if (hit) return hit[1];
  return `exports/${cid}`;
}

function githubHeaders(token) {
  return {
    authorization: `Bearer ${token}`,
    accept: 'application/vnd.github+json',
    'x-github-api-version': '2022-11-28',
    'content-type': 'application/json',
  };
}

function refPath(branch) {
  return String(branch).split('/').map(encodeURIComponent).join('/');
}

async function ensureBranch(owner, name, branch, headers) {
  const base = `https://api.github.com/repos/${owner}/${name}`;
  const refUrl = `${base}/git/ref/heads/${refPath(branch)}`;
  let r = await fetch(refUrl, { headers });
  if (r.ok) return;
  if (r.status !== 404) throw new Error(`GitHub branch check failed: ${r.status}`);
  r = await fetch(base, { headers });
  if (!r.ok) throw new Error(`GitHub repo lookup failed: ${r.status}`);
  const repoInfo = await r.json();
  const defaultBranch = repoInfo.default_branch || 'main';
  r = await fetch(`${base}/git/ref/heads/${refPath(defaultBranch)}`, { headers });
  if (!r.ok) throw new Error(`GitHub default branch lookup failed: ${r.status}`);
  const defRef = await r.json();
  const sha = defRef.object && defRef.object.sha;
  if (!sha) throw new Error('GitHub default branch has no sha');
  r = await fetch(`${base}/git/refs`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ ref: `refs/heads/${branch}`, sha }),
  });
  if (!r.ok) {
    const text = await r.text();
    if (r.status === 422 && /already exists/i.test(text)) return;
    throw new Error(`GitHub branch create failed: ${r.status} ${text.slice(0, 200)}`);
  }
}

async function pushToDestination(cid, csv, repo, branch, token) {
  const [owner, name] = String(repo).split('/');
  if (!owner || !name) throw new Error('Repo must be owner/repo');
  const headers = githubHeaders(token);
  await ensureBranch(owner, name, branch, headers);
  const filePath = `exports/${cid}/latest.csv`;
  const api = `https://api.github.com/repos/${owner}/${name}/contents/${filePath}`;
  let sha;
  let currentContent = null;
  let r = await fetch(`${api}?ref=${encodeURIComponent(branch)}`, { headers });
  if (r.ok) {
    const j = await r.json();
    sha = j.sha;
    if (j.content && j.encoding === 'base64') {
      try { currentContent = Buffer.from(j.content, 'base64').toString('utf8'); } catch {}
    }
  } else if (r.status !== 404) {
    throw new Error(`GitHub GET failed: ${r.status}`);
  }
  if (currentContent === csv) {
    return { ok: true, repo, branch, path: filePath, skipped: 'unchanged', sha };
  }
  const body = {
    message: `chore(export): refresh ${cid} CSV`,
    content: Buffer.from(csv, 'utf8').toString('base64'),
    branch,
  };
  if (sha) body.sha = sha;
  r = await fetch(api, { method: 'PUT', headers, body: JSON.stringify(body) });
  if (!r.ok) {
    const text = await r.text();
    throw new Error(`GitHub PUT failed: ${r.status} ${text.slice(0, 300)}`);
  }
  const j = await r.json();
  return { ok: true, repo, branch, path: filePath, commit: (j.commit && j.commit.sha) || null };
}

export async function pushCompanyCsvToGitHub(cid, csv) {
  boundTenant(cid);
  const token = process.env.GITHUB_EXPORT_TOKEN;
  if (!token) throw new Error('GITHUB_EXPORT_TOKEN is not set');

  const strict = statelessRuntime();
  if (strict) {
    for (const repo of strict.exports) {
      const r = await fetch(`https://api.github.com/repos/${repo}`, {
        headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${token}` },
        redirect: 'error', signal: AbortSignal.timeout(10000),
      });
      if (!r.ok) throw new Error('Export destination privacy could not be verified.');
      const meta = await r.json();
      if (meta.private !== true || meta.visibility !== 'private' || meta.full_name?.toLowerCase() !== repo.toLowerCase())
        throw new Error('Stateless raw export requires an approved private repository.');
    }
  }
  const destinations = strict ? strict.exports.map(repo => ({ repo, branch: `exports/${cid}` })) : [
    { repo: repoForCid(cid), branch: branchForCid(cid) },
    ...extraReposForCid(cid).map(repo => ({ repo, branch: extraBranchForCid(cid) })),
  ];

  const seen = new Set();
  const unique = [];
  for (const d of destinations) {
    const key = `${d.repo}@${d.branch}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(d);
  }

  const results = [];
  let allOk = true;
  for (const d of unique) {
    try {
      results.push(await pushToDestination(cid, csv, d.repo, d.branch, token));
    } catch (e) {
      allOk = false;
      results.push({ ok: false, repo: d.repo, branch: d.branch, error: String(e.message || e).slice(0, 300) });
    }
  }
  if (!results.length) throw new Error('No export destinations configured for ' + cid);
  return { ok: allOk, cid, results, primary: results[0] };
}
