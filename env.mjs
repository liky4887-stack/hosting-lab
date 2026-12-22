import fs from 'node:fs';
if (process.env.LAB_STATELESS_MODE !== '1' && process.env.LAB_TEST_FIXTURES !== '1' && process.env.NODE_ENV !== 'test') {
  if (fs.existsSync('.env') && typeof process.loadEnvFile === 'function') {
    try { process.loadEnvFile('.env'); } catch {}
  }
}


// Bootstrap access file from LAB_ACCESS_BOOTSTRAP_KEY if missing
{
  const _crypto = await import('node:crypto');
  const _file = process.env.LAB_ACCESS_FILE;
  const _key = process.env.LAB_ACCESS_BOOTSTRAP_KEY;
  if (process.env.LAB_STATELESS_MODE !== '1' && _file && _key && !fs.existsSync(_file)) {
    try {
      const hash = _crypto.createHash('sha256').update(_key).digest('hex');
      const dir = _file.includes('/') ? _file.substring(0, _file.lastIndexOf('/')) : '.';
      if (dir && dir !== '.' && !fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      fs.writeFileSync(_file, JSON.stringify([{ role: 'owner', sha256: hash }], null, 2), { mode: 0o600 });
      console.log('Bootstrapped access file from LAB_ACCESS_BOOTSTRAP_KEY');
    } catch (e) {
      console.error('Failed to bootstrap access file:', e.message);
    }
  }
}
