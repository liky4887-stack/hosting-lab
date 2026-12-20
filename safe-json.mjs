export function parseJsonSafe(raw) {
  if (typeof raw !== 'string') return null;
  let t = raw.trim();
  if (!t) return null;
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
    t = t.slice(1, -1);
  }
  try { return JSON.parse(t); } catch {}

  // One level of escaping: \" -> " and \\ -> \
  const a = t.split('\\"').join('"').split('\\\\').join('\\');
  try { return JSON.parse(a); } catch {}

  // Two levels of escaping
  const b = a.split('\\"').join('"').split('\\\\').join('\\');
  try { return JSON.parse(b); } catch {}

  return null;
}
