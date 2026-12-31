// Indexes of the Moodle import records (M2-11, #115). createIndex with the same spec is a no-op, so this is idempotent.
module.exports = {
  async up(db) {
    const imports = db.collection('chapters_imports');
    // Idempotency of importChapterFromMoodle: one import per (owner, Idempotency-Key); a concurrent repeat loses.
    await imports.createIndex({ ownerId: 1, key: 1 }, { name: 'owner_key_unique', unique: true });
    // The cleanup (AS-06) looks for old records by state.
    await imports.createIndex({ state: 1, created: 1 }, { name: 'state_created' });
  },
  // Rollback of a release never runs down() (runbook docs/runbooks/deploy.md); kept for manual use only.
  async down(db) {
    for (const name of ['owner_key_unique', 'state_created']) {
      await db
        .collection('chapters_imports')
        .dropIndex(name)
        // eslint-disable-next-line mish/no-dropped-rejection -- manual rollback only: the index may be gone already
        .catch(() => undefined);
    }
  },
};
