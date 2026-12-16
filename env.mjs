import fs from 'node:fs';
if (process.env.LAB_TEST_FIXTURES !== '1' && process.env.NODE_ENV !== 'test') {
  if (fs.existsSync('.env') && typeof process.loadEnvFile === 'function') {
    try { process.loadEnvFile('.env'); } catch {}
  }
}
