// Indexes of the `users` module (M2-9, ADR 0005 R32). createIndex with the same spec is a no-op, so this is
// idempotent. listUsers filters by role and sorts by the normalized name.
module.exports = {
  async up(db) {
    await db.collection('users').createIndexes([{ key: { roles: 1, nameKey: 1, _id: 1 }, name: 'roles_nameKey' }]);
  },
  // Rollback of a release never runs down() (runbook docs/runbooks/deploy.md); kept for manual use only.
  async down(db) {
    await db
      .collection('users')
      .dropIndex('roles_nameKey')
      // eslint-disable-next-line mish/no-dropped-rejection -- manual rollback only: the index may be gone already
      .catch(() => undefined);
  },
};
