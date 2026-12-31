// Index of the analytics erasure in the kit's outbox (AN-2, ADR 0008 R72, AN-004): `LearningEventRecorded` is the one
// event type allowed to carry a pseudonym (`data.k`), and the erasure removes a learner's entries in every state. Partial,
// so only learning events are indexed and the relay's hot path for other events is untouched.
module.exports = {
  async up(db) {
    await db
      .collection('kit_outbox')
      .createIndex(
        { 'envelope.data.k': 1 },
        { name: 'learning_k', partialFilterExpression: { 'envelope.type': 'LearningEventRecorded' } },
      );
  },
  // Rollback of a release never runs down() (runbook docs/runbooks/deploy.md); kept for manual use only.
  async down(db) {
    await db
      .collection('kit_outbox')
      .dropIndex('learning_k')
      // eslint-disable-next-line mish/no-dropped-rejection -- manual rollback only: the index may be gone already
      .catch(() => undefined);
  },
};
