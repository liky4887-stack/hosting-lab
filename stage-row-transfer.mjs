// Acknowledge the exact payload copied to the destination, never an entire source.
export async function transferStageRow(row, { copy, removeIfUnchanged, purge, dryRun }) {
  if (dryRun) return { copied: false, cleanup: 'not_requested' };
  try { await copy(); }
  catch { return { copied: false, cleanup: 'not_requested' }; }
  if (!purge) return { copied: true, cleanup: 'not_requested' };
  try {
    const deleted = await removeIfUnchanged(row.collection, row.id, row.doc);
    return { copied: true, cleanup: deleted ? 'deleted' : 'changed_or_already_removed' };
  } catch { return { copied: true, cleanup: 'failed' }; }
}

export async function removeExactStagedPayload(conn, collection, id, originalDoc) {
  const [result] = await conn.query(
    'DELETE FROM stage_docs WHERE collection = ? AND id = ? AND BINARY collection = BINARY ? AND BINARY id = BINARY ? AND BINARY doc = BINARY ?',
    [collection, id, collection, id, originalDoc],
  );
  return result.affectedRows === 1;
}
