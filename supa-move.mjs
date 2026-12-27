export async function move(a, b, n) {
  const s = 'store_' + Number(n), t = s + '.records';
  await b.query('CREATE SCHEMA IF NOT EXISTS ' + s);
  await b.query('CREATE TABLE IF NOT EXISTS ' + t + ' (tenant text NOT NULL, generation integer NOT NULL, collection text NOT NULL, id text NOT NULL, data jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (tenant, generation, collection, id))');
  const { rows } = await a.query('SELECT tenant, generation, collection, id, data::text AS data, updated_at::text AS at FROM ' + t);
  let added = 0, conflict = 0;
  for (const r of rows) {
    const k = [r.tenant, r.generation, r.collection, r.id];
    const i = await b.query('INSERT INTO ' + t + ' (tenant, generation, collection, id, data, updated_at) VALUES ($1,$2,$3,$4,$5::text::jsonb,$6::text::timestamptz) ON CONFLICT DO NOTHING RETURNING id', [...k, r.data, r.at]);
    added += i.rows.length;
    const ok = await b.query('SELECT 1 FROM ' + t + ' WHERE tenant=$1 AND generation=$2 AND collection=$3 AND id=$4 AND data=$5::text::jsonb', [...k, r.data]);
    if (!ok.rows.length) conflict++;
  }
  return { rows: rows.length, added, conflict };
}
