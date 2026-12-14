// Indexes of the chapters' version history (PV-13, #54, ADR 0009 R92, CH-042…045). createIndex with the same spec is
// a no-op, so this is idempotent. Indexes only (D8: the app has no data, no data migration, no down()).
// - chapters_versions chapterId + version: the history of a chapter, newest first (list, trim to 20, delete with the
//   chapter). `_id` is `<chapterId>:<version>`, so one state per version is already unique.
// - chapters_versions expireAt: TTL, a version disappears 180 days after the save that replaced it.
// - chapters_versions imageIds: the image cleanup asks which unused images a version still holds (CH-045).
module.exports = {
  async up(db) {
    await db.collection('chapters_versions').createIndexes([
      { key: { chapterId: 1, version: -1 }, name: 'chapterId_version' },
      { key: { expireAt: 1 }, name: 'expireAt_ttl', expireAfterSeconds: 0 },
      { key: { imageIds: 1 }, name: 'imageIds' },
    ]);
  },
};
