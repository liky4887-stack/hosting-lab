import { createHash, randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';

const digest = value => createHash('sha256').update(value).digest('hex');
const keyPattern = /^[a-zA-Z0-9_-]{43,128}$/;
const tenantPattern = /^[a-z][a-z0-9-]{0,39}$/;
const COOKIE = 'lab_session';
const TTL = 8 * 60 * 60 * 1000;
const TICKET_MAX = 512;

export async function loadAccess(file) {
  const principals = new Map();
  const sessions = new Map();
  if (file) {
    const stat = await fs.stat(file);
    if (!stat.isFile() || (stat.mode & 0o077) || stat.size > 262144) throw new Error('LAB_ACCESS_FILE must be a private regular file (0600)');
    const config = JSON.parse(await fs.readFile(file, 'utf8'));
    if (!Array.isArray(config) || !config.some(p => p?.role === 'owner')) throw new Error('LAB_ACCESS_FILE requires at least one owner');
    for (const p of config) {
      if (!p || typeof p.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(p.sha256) || principals.has(p.sha256) ||
          !(p.role === 'owner' && !Object.hasOwn(p, 'tenant') || p.role === 'tenant' && typeof p.tenant === 'string' && tenantPattern.test(p.tenant))) {
        throw new Error('Invalid account entry in LAB_ACCESS_FILE');
      }
      principals.set(p.sha256, Object.freeze({role:p.role, tenant:p.tenant ?? null}));
    }
  }
  const identify = key => typeof key === 'string' && keyPattern.test(key) ? principals.get(digest(key)) : undefined;
  function sessionId(req) {
    const parts = (req.headers.cookie ?? '').split(';').map(x => x.trim()).filter(x => x.startsWith(`${COOKIE}=`));
    const id = parts.length === 1 ? parts[0].slice(COOKIE.length+1) : '';
    return /^[a-zA-Z0-9_-]{43}$/.test(id) ? digest(id) : null;
  }
  return {
    configured: principals.size > 0,
    identify,
    principal(req) {
      if (req.headers.authorization !== undefined) {
        const auth = /^Bearer ([a-zA-Z0-9_-]+)$/.exec(req.headers.authorization);
        return auth && identify(auth[1]);
      }
      const key = sessionId(req);
      const s = sessions.get(key);
      if (s && s.expires <= Date.now()) sessions.delete(key);
      else if (s) return s.principal;
    },
    login(req, res, key) {
      const principal = identify(key);
      if (!principal) return false;
      this.logout(req,res);
      const now = Date.now();
      for (const [id, value] of sessions) if (value.expires <= now) sessions.delete(id);
      if (sessions.size >= TICKET_MAX) sessions.delete(sessions.keys().next().value);
      const id = randomBytes(32).toString('base64url');
      sessions.set(digest(id), {principal, expires: now + TTL});
      res.setHeader('Set-Cookie', `${COOKIE}=${id}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${TTL/1000}`);
      return true;
    },
    logout(req, res) {
      sessions.delete(sessionId(req));
      res.setHeader('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`);
    },
  };
}

// The tenant surface is an allowlist. New routes are owner-only until explicitly scoped.
export function tenantRoute(method, pathname, tenant) {
  if (method !== 'GET') return false;
  return pathname === '/' || pathname === '/operations' || pathname === `/sites/${tenant}` || pathname === `/sites/${tenant}/`;
}
