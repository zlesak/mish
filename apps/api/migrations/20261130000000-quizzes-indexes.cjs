// Indexes of the `quizzes` module (M3-4) and of the quizzes' part of the models usage projection (ADR 0006 extension
// of R27). createIndex with the same spec is a no-op, so this is idempotent. The list filters by access (state, owner,
// chapter) and the listing filters, sorted by name/created/updated (#91, QZ-042).
module.exports = {
  async up(db) {
    await db.collection('quizzes_quizzes').createIndexes([
      { key: { state: 1, nameKey: 1, _id: 1 }, name: 'state_nameKey' },
      { key: { ownerId: 1, updated: -1 }, name: 'ownerId_updated' },
      { key: { chapterId: 1 }, name: 'chapterId' },
      { key: { nameKey: 1, _id: 1 }, name: 'nameKey' },
      { key: { updated: -1, _id: -1 }, name: 'updated' },
      { key: { created: -1, _id: -1 }, name: 'created' },
    ]);
    // Tombstones of the quizzes' usage entries expire like the chapters' (docs/events.md "Náhrobek").
    await db
      .collection('models_usage_quizzes')
      .createIndex({ expireAt: 1 }, { name: 'tombstone_ttl', expireAfterSeconds: 0 });
  },
  // Rollback of a release never runs down() (runbook docs/runbooks/deploy.md); kept for manual use only.
  async down(db) {
    for (const [collection, names] of [
      ['quizzes_quizzes', ['state_nameKey', 'ownerId_updated', 'chapterId', 'nameKey', 'updated', 'created']],
      ['models_usage_quizzes', ['tombstone_ttl']],
    ]) {
      for (const name of names) {
        await db
          .collection(collection)
          .dropIndex(name)
          // eslint-disable-next-line mish/no-dropped-rejection -- manual rollback only: the index may be gone already
          .catch(() => undefined);
      }
    }
  },
};
