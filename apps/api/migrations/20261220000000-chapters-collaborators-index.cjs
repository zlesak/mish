// The collaborators of a chapter (ADR 0010 R99, #393; CRS-034, SRC-026). Index only (D8: the app has no data, no data
// migration, no backfill, no down()); createIndex with the same spec is a no-op, so this is idempotent.
// - collaborators_userId: `listChapters?shareable=true` (a teacher's own chapters OR the ones shared with her; the own
//   ones go through the existing ownerId indexes). Sparse in effect: a chapter without collaborators has no entry.
module.exports = {
  async up(db) {
    await db.collection('chapters').createIndex({ 'collaborators.userId': 1 }, { name: 'collaborators_userId' });
  },
};
