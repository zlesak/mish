// Indexes of the stored projections of problems (PV-8, #233, ADR 0009 R88; QZ-049, CH-039). createIndex with the same
// spec is a no-op, so this is idempotent. Indexes only (D8: the app has no data, no data migration, no backfill, no
// down()). Partial on `issueCount > 0`: only quizzes and chapters with a problem are in them (few), and the query of
// `hasIssues=true` carries exactly that predicate, so the planner may use them.
// - issues_ownerId_updated: a teacher's "Vyžaduje pozornost" (own, newest first) and the filtered lists of the owner.
// - issues_updated: the admin's (every owner), newest first.
// The model-event consumers find the quizzes and chapters over a model by the existing `modelIds` indexes.
const PARTIAL = { partialFilterExpression: { issueCount: { $gt: 0 } } };

module.exports = {
  async up(db) {
    for (const collection of ['quizzes_quizzes', 'chapters']) {
      await db.collection(collection).createIndexes([
        { key: { ownerId: 1, updated: -1, _id: -1 }, name: 'issues_ownerId_updated', ...PARTIAL },
        { key: { updated: -1, _id: -1 }, name: 'issues_updated', ...PARTIAL },
      ]);
    }
  },
};
