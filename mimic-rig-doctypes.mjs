import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { installMimicWithSupport, replacementCredentials } from './erp-replacement-support.mjs';

try {
  const args = new Set(process.argv.slice(2));
  if ([...args].some(value => !['--apply', '--manual'].includes(value))) throw Error('Supported flags: --apply, --manual. The default is read-only.');
  const apply = args.has('--apply');
  const mode = args.has('--manual') ? 'manual' : 'auto';
  const active = process.env.ERP_CURRENT_URL;
  const target = process.env.ERP_REPLACEMENT_URL;
  const token = replacementCredentials({ active, target, mode,
    automatic: mode === 'auto' ? JSON.parse(process.env.ERP_REPLACEMENT_LINKS_JSON || '{}') : null,
    manual: { key: process.env.ERP_REPLACEMENT_API_KEY, secret: process.env.ERP_REPLACEMENT_API_SECRET } });
  if (apply) {
    const activeOrigins = JSON.parse(process.env.ERP_CURRENT_ORIGINS_JSON || '[]');
    const [oldSite, newSite] = [process.env.ERP_CURRENT_PROVIDER_SITE_ID, process.env.ERP_REPLACEMENT_PROVIDER_SITE_ID];
    if (!Array.isArray(activeOrigins) || !activeOrigins.includes(new URL(active).origin) ||
        activeOrigins.some(value => new URL(value).hostname === new URL(token.origin).hostname) ||
        !oldSite?.trim() || !newSite?.trim() || oldSite === newSite ||
        process.env.ERP_REPLACEMENT_APPROVED_ORIGIN !== token.origin) {
      throw Error('Confirm distinct dashboard site identities, all active aliases and the approved replacement origin before applying.');
    }
  }
  const root = process.env.RIG_DOCTYPE_ROOT;
  if (!root) throw Error('Set RIG_DOCTYPE_ROOT to the directory containing the checked Rig DocType definitions.');
  const schemas = [];
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    try {
      const meta = JSON.parse(await readFile(path.join(root, entry.name, `${entry.name}.json`), 'utf8'));
      if (meta.doctype === 'DocType') schemas.push(meta);
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  const request = async (method, relative, data) => {
    try {
      const result = await fetch(new URL(relative, token.origin), { method, redirect: 'error', signal: AbortSignal.timeout(15000),
        headers: { accept: 'application/json', authorization: `token ${token.key}:${token.secret}`, ...(data ? { 'content-type': 'application/json' } : {}) },
        ...(data ? { body: JSON.stringify(data) } : {}) });
      return { status: result.status, body: await result.json().catch(() => null) };
    } catch { return { status: 0 }; }
  };
  const report = await installMimicWithSupport({ schemas, request, apply });
  console.log(JSON.stringify(report, null, 2));
  if (!report.ready) process.exitCode = 2;
} catch {
  // Never print environment values or provider responses; the latter can contain private records.
  console.error('Mimic installation did not pass. Check the replacement-only link, token mode, schema dependencies and resulting DocTypes. No active link was changed.');
  process.exitCode = 1;
}
