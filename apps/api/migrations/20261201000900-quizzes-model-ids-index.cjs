// Index of the quizzes over one model (V11-9, MOD-019): the impact preview of a model file replacement reads the
// quizzes whose texture questions use the model (`modelIds`). createIndex with the same spec is a no-op (idempotent).
module.exports = {
  async up(db) {
    await db.collection('quizzes_quizzes').createIndex({ modelIds: 1 }, { name: 'modelIds' });
  },
  // Rollback of a release never runs down() (runbook docs/runbooks/deploy.md); kept for manual use only.
  async down(db) {
    await db
      .collection('quizzes_quizzes')
      .dropIndex('modelIds')
      // eslint-disable-next-line mish/no-dropped-rejection -- manual rollback only: the index may be gone already
      .catch(() => undefined);
  },
};
