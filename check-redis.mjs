import { getRedis } from './db.mjs';
const r = await getRedis();
await r.set('lab:test:ping', JSON.stringify({ ok: true, at: new Date().toISOString() }), { PX: 5000 });
const v = await r.get('lab:test:ping');
console.log('Redis OK:', v);
await r.quit();
