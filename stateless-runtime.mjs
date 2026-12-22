import fs from 'node:fs';

export const statelessMode = () => process.env.LAB_STATELESS_MODE === '1';
const slug = /^[a-z][a-z0-9-]{1,39}$/;
const ref = /^[A-Z][A-Z0-9_]{5,79}$/;
const repoMatch = /^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}\/[a-zA-Z0-9_.-]{1,100}$/;
const fields = (value, keys) => value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
function invalid() { throw new Error('Stateless runtime configuration is incomplete or invalid; no local fallback.'); }
function privatePg(item) {
  if (!item || !['host', 'user', 'password'].every(key => typeof item[key] === 'string' && item[key].trim()) ||
      !Number.isInteger(Number(item.port)) || Number(item.port) < 1 || Number(item.port) > 65535 || !['1', 'true', true, 1].includes(item.ssl)) invalid();
  return { ...item };
}
function tlsUrl(raw, protocol) {
  try { const u = new URL(raw); return u.protocol === protocol && !!u.hostname; } catch { return false; }
}

export function validateStatelessRuntime(manifest, { tenant, bridgeTenant, secret }) {
  if (!fields(manifest, ['version', 'tenants']) || manifest.version !== 1 || !Array.isArray(manifest.tenants) ||
      !slug.test(tenant ?? '') || bridgeTenant !== tenant || typeof secret !== 'function') invalid();
  const known = new Set(), refs = new Set(), repositories = new Set();
  for (const item of manifest.tenants) {
    if (!fields(item, ['id', 'secretRef', 'exportRepos']) || !slug.test(item.id ?? '') || !ref.test(item.secretRef ?? '') ||
        known.has(item.id) || refs.has(item.secretRef) || !Array.isArray(item.exportRepos) || !item.exportRepos.length ||
        !item.exportRepos.every(value => typeof value === 'string' && repoMatch.test(value)) ||
        new Set(item.exportRepos.map(x => x.toLowerCase())).size !== item.exportRepos.length) invalid();
    for (const repo of item.exportRepos) {
      const normalized=repo.toLowerCase();
      if(repositories.has(normalized)) invalid();
      repositories.add(normalized);
    }
    known.add(item.id); refs.add(item.secretRef);
  }
  const selected = manifest.tenants.find(item => item.id === tenant);
  if (!selected) invalid();
  let bundle;
  try { bundle = JSON.parse(secret(selected.secretRef)); } catch { invalid(); }
  if (!fields(bundle, ['tenant', 'stores', 'maria', 'redisUrl', 'siteUrl', 'access', 'erp']) || bundle.tenant !== tenant ||
      !fields(bundle.stores, ['1', '2', '3', '4', '5']) || !tlsUrl(bundle.redisUrl, 'rediss:') ||
      !(bundle.siteUrl === null || tlsUrl(bundle.siteUrl, 'https:')) || !Array.isArray(bundle.access) ||
      !bundle.access.some(a => a?.role === 'owner') || !bundle.access.every(a => {
        const keys = a?.role === 'owner' ? ['role', 'sha256'] : ['role', 'tenant', 'sha256'];
        return fields(a, keys) && (a.role === 'owner' || (a.role === 'tenant' && a.tenant === tenant)) && /^[a-f0-9]{64}$/.test(a.sha256);
      })) invalid();
  if (!bundle.maria || typeof bundle.maria !== 'object' || Array.isArray(bundle.maria) || !Object.keys(bundle.maria).length) invalid();
  const sources = Object.fromEntries(Object.entries(bundle.maria).map(([id, cfg]) => {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,39}$/.test(id) || !cfg || typeof cfg.database !== 'string' || !cfg.database) invalid();
    return [id, privatePg(cfg)];
  }));
  const stores = Object.fromEntries(Object.entries(bundle.stores).map(([id, cfg]) => [id, privatePg(cfg)]));
  if (!fields(bundle.erp, ['site_url', 'api_key', 'api_secret']) ||
      !tlsUrl(bundle.erp.site_url, 'https:') || new URL(bundle.erp.site_url).origin !== bundle.erp.site_url ||
      !['api_key', 'api_secret'].every(k => typeof bundle.erp[k] === 'string' && /^[A-Za-z0-9_-]+$/.test(bundle.erp[k]))) invalid();
  if (bundle.siteUrl !== null) { const u = new URL(bundle.siteUrl); if (u.username || u.password) invalid(); }
  const name = 'company-' + tenant;
  const companyPool = { shards: 5, stores, redis_url: bundle.redisUrl, site_url: bundle.siteUrl };
  return { tenant, exports: [...selected.exportRepos], sources, erp: Object.freeze(bundle.erp), access: bundle.access,
    registry: { companies: { [tenant]: { id: tenant, name: tenant, siteTitle: '', storage: 'mariadb' } } },
    pools: { pools: { [name]: companyPool, lab: companyPool }, tenant_pools: { [tenant]: name } } };
}

let runtime;
export function statelessRuntime() {
  if (!statelessMode()) return null;
  if (runtime) return runtime;
  if (!process.env.LAB_TENANT_MANIFEST_FILE || process.env.LAB_STATE_IN_DB === '0' || !process.env.GITHUB_EXPORT_TOKEN) invalid();
  let manifest;
  try { manifest = JSON.parse(fs.readFileSync(process.env.LAB_TENANT_MANIFEST_FILE, 'utf8')); } catch { invalid(); }
  runtime = validateStatelessRuntime(manifest, { tenant: process.env.LAB_TENANT_ID,
    bridgeTenant: process.env.BRIDGE_TENANT, secret: reference => process.env[reference] });
  return runtime;
}

export function boundTenant(value) {
  const current = statelessRuntime();
  if (current && value !== current.tenant) throw new Error('Tenant not available in this deployment.');
}
