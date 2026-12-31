// Indexes of the `assessment` module (M3-5, ADR 0006 R44, R46, R49). createIndex with the same spec is a no-op, so this
// is idempotent. Two of them carry rules, not only speed:
// - attempts_running: at most one in-progress attempt per (user, quiz) – concurrent starts create one (ASM-004);
// - attempts_number: attempt numbers are unique per (user, quiz) – concurrent starts cannot pass maxAttempts (ASM-049);
// - results_attempt: one result per attempt – a second close can never add a second result (ASM-020, ASM-046).
module.exports = {
  async up(db) {
    await db.collection('assessment_attempts').createIndexes([
      { key: { userId: 1, quizId: 1, number: 1 }, name: 'attempts_number', unique: true },
      {
        key: { userId: 1, quizId: 1 },
        name: 'attempts_running',
        unique: true,
        partialFilterExpression: { state: 'in-progress' },
      },
      { key: { state: 1, deadline: 1 }, name: 'attempts_deadline' },
    ]);
    await db.collection('assessment_results').createIndexes([
      { key: { attemptId: 1 }, name: 'results_attempt', unique: true },
      { key: { userId: 1, created: -1 }, name: 'results_user' },
      { key: { quizId: 1, created: -1 }, name: 'results_quiz' },
      { key: { chapterId: 1, created: -1 }, name: 'results_chapter' },
      { key: { created: -1, _id: -1 }, name: 'results_created' },
    ]);
    await db.collection('assessment_quiz_owners').createIndexes([{ key: { ownerId: 1 }, name: 'owners_owner' }]);
  },
  // Rollback of a release never runs down() (runbook docs/runbooks/deploy.md); kept for manual use only.
  async down(db) {
    const drop = (c, n) =>
      db
        .collection(c)
        .dropIndex(n)
        // eslint-disable-next-line mish/no-dropped-rejection -- manual rollback only: the index may be gone already
        .catch(() => undefined);
    for (const n of ['attempts_number', 'attempts_running', 'attempts_deadline']) await drop('assessment_attempts', n);
    for (const n of ['results_attempt', 'results_user', 'results_quiz', 'results_chapter', 'results_created'])
      await drop('assessment_results', n);
    await drop('assessment_quiz_owners', 'owners_owner');
  },
};
