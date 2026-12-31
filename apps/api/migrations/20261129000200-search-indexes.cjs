// Indexes of the `search` module (M2-9, ADR 0005 R26). createIndex with the same spec is a no-op, so this is
// idempotent. The query itself is a substring match per word (no index can serve it, R26: not `$text`); the indexes
// serve the tombstone TTL and the reindex clean-up (`deleted` + `indexedAt`).
module.exports = {
  async up(db) {
    await db.collection('search_chapters').createIndexes([
      // Tombstones of deleted chapters disappear after 7 days (docs/events.md "Náhrobek"); live entries have no expireAt.
      { key: { expireAt: 1 }, name: 'expireAt_ttl', expireAfterSeconds: 0 },
      { key: { deleted: 1, indexedAt: 1 }, name: 'deleted_indexedAt' },
    ]);
  },
  // Rollback of a release never runs down() (runbook docs/runbooks/deploy.md); kept for manual use only.
  async down(db) {
    for (const name of ['expireAt_ttl', 'deleted_indexedAt']) {
      await db
        .collection('search_chapters')
        .dropIndex(name)
        // eslint-disable-next-line mish/no-dropped-rejection -- manual rollback only: the index may be gone already
        .catch(() => undefined);
    }
  },
};
