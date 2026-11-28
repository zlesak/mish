// First migration (W11): a migration name may appear in the changelog only once. migrate-mongo itself does not
// enforce it; with the index, a second app start racing past an expired lock fails on insert instead of recording a
// migration twice. createIndex with the same spec is a no-op, so the migration is idempotent on its own as well.
module.exports = {
  async up(db) {
    await db.collection('platform_migrations').createIndex({ fileName: 1 }, { unique: true, name: 'fileName_unique' });
  },
  // Rollback of a release never runs down() (runbook docs/runbooks/deploy.md); kept for manual use only.
  async down(db) {
    await db.collection('platform_migrations').dropIndex('fileName_unique');
  },
};
