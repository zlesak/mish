// Index of the chapter reach (AN-5, ADR 0008 R75 point 3, AN-026). The reach of one chapter reads its subchapter records
// (`o.t: 'subchapter'`, `o.p` = the chapter): without this index that is a scan of every statement. The chapter-opened
// record is served by `object_verb_ts` of 20261203000000. Partial: only records with a parent carry it. createIndex with
// the same spec is a no-op.
module.exports = {
  async up(db) {
    await db.collection('analytics_statements').createIndexes([
      {
        key: { 'o.p': 1, 'o.t': 1 },
        name: 'parent_objectType',
        partialFilterExpression: { 'o.p': { $exists: true } },
      },
    ]);
  },
  // Rollback of a release never runs down() (runbook docs/runbooks/deploy.md); kept for manual use only.
  async down(db) {
    await db
      .collection('analytics_statements')
      .dropIndex('parent_objectType')
      // eslint-disable-next-line mish/no-dropped-rejection -- manual rollback only: the index may be gone already
      .catch(() => undefined);
  },
};
