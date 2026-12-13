// Indexes of attempts and results by the model of their texture-question snapshots (PV-2, MOD-026, MOD-027, R89):
// replacing a model's files and the daily cleanup of its older trees ask whether ANY attempt or result names a file
// of that model (AttemptSnapshotFiles.anySnapshotFile). The existing indexes all start from the user or the quiz, so
// without these that question would scan every attempt and result. Multikey over the snapshot arrays; createIndex
// with the same spec is a no-op (idempotent). No down(): D8, a release is never rolled back by a migration.
module.exports = {
  async up(db) {
    await db
      .collection('assessment_attempts')
      .createIndex({ 'snapshot.questions.model.modelId': 1 }, { name: 'attempts_snapshot_model' });
    await db
      .collection('assessment_results')
      .createIndex({ 'items.question.model.modelId': 1 }, { name: 'results_snapshot_model' });
  },
};
