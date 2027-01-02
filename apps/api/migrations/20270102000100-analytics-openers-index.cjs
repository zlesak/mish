// Index of the most read chapters of the summary of use (#1061): only the "chapter opened" records, by time, with what
// the count groups by. createIndex with the same spec is a no-op, so this is idempotent. An index only (D8: the app has
// no data, no data migration, no down()).
module.exports = {
  async up(db) {
    await db.collection('analytics_statements').createIndexes([
      {
        key: { ts: 1, 'o.id': 1, k: 1 },
        name: 'chapter_opened',
        partialFilterExpression: { v: 'experienced', 'o.t': 'chapter' },
      },
    ]);
  },
};
