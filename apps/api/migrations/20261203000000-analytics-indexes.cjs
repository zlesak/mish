// Indexes of the `analytics` module (AN-2, ADR 0008 R70/R73). `analytics_statements`:
// - `{ k, ts: -1 }` the learner's own records (summary, data overview, erasure);
// - `{ 'o.id', v, ts: -1 }` reach of a chapter/subchapter and everything about one object;
// - `{ 'c.quizId', v }` study and result of a quiz; `{ 'c.modelId', 'o.t' }` problem areas of a model;
// - TTL `{ ts }`: raw records expire 395 days after they happened (AN-003, R73). The TTL monitor uses the database's
//   clock. Changing the retention is a new migration that drops and re-creates `ts_ttl` (not `collMod`: migrations run
//   as the readWrite app user; runbook), never an edit of this one.
// `analytics_preferences` and `analytics_rollups` are looked up by `_id` only. createIndex with the same spec is a no-op.
const RETENTION_S = 395 * 24 * 3600;

module.exports = {
  RETENTION_S,
  async up(db) {
    await db.collection('analytics_statements').createIndexes([
      { key: { k: 1, ts: -1 }, name: 'k_ts' },
      { key: { 'o.id': 1, v: 1, ts: -1 }, name: 'object_verb_ts' },
      { key: { 'c.quizId': 1, v: 1 }, name: 'quiz_verb' },
      { key: { 'c.modelId': 1, 'o.t': 1 }, name: 'model_objectType' },
      { key: { ts: 1 }, name: 'ts_ttl', expireAfterSeconds: RETENTION_S },
    ]);
    for (const name of ['analytics_preferences', 'analytics_rollups']) {
      await db.createCollection(name).catch((error) => {
        if (error.codeName !== 'NamespaceExists') throw error;
      });
    }
  },
  // Rollback of a release never runs down() (runbook docs/runbooks/deploy.md); kept for manual use only.
  async down(db) {
    for (const name of ['k_ts', 'object_verb_ts', 'quiz_verb', 'model_objectType', 'ts_ttl']) {
      await db
        .collection('analytics_statements')
        .dropIndex(name)
        // eslint-disable-next-line mish/no-dropped-rejection -- manual rollback only: the index may be gone already
        .catch(() => undefined);
    }
  },
};
