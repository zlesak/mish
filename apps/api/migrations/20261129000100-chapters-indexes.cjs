// Indexes of the `chapters` module (M2-5). createIndex with the same spec is a no-op, so this is idempotent. The list
// filters by access (state, owner, grants) and by the listing filters, sorted by name/created/updated (#91).
module.exports = {
  async up(db) {
    const chapters = db.collection('chapters');
    await chapters.createIndexes([
      { key: { state: 1, nameKey: 1, _id: 1 }, name: 'state_nameKey' },
      { key: { ownerId: 1, updated: -1 }, name: 'ownerId_updated' },
      { key: { modelIds: 1 }, name: 'modelIds' },
      { key: { updated: -1, _id: -1 }, name: 'updated' },
      { key: { created: -1, _id: -1 }, name: 'created' },
      { key: { 'accessGrants.target.type': 1, 'accessGrants.target.userId': 1 }, name: 'accessGrants_target' },
    ]);
  },
  // Rollback of a release never runs down() (runbook docs/runbooks/deploy.md); kept for manual use only.
  async down(db) {
    for (const name of ['state_nameKey', 'ownerId_updated', 'modelIds', 'updated', 'created', 'accessGrants_target']) {
      await db
        .collection('chapters')
        .dropIndex(name)
        // eslint-disable-next-line mish/no-dropped-rejection -- manual rollback only: the index may be gone already
        .catch(() => undefined);
    }
  },
};
