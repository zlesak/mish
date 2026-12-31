// Indexes of the reading progress of the `chapters` module (V11-4, ADR 0007 R56). `{ userId, lastVisited: -1 }` serves
// "my chapters in progress" (newest first); `{ chapterId }` serves the delete of a chapter's progress with the chapter.
// createIndex with the same spec is a no-op, so this is idempotent.
module.exports = {
  async up(db) {
    await db.collection('chapter_reading').createIndexes([
      { key: { userId: 1, lastVisited: -1 }, name: 'userId_lastVisited' },
      { key: { chapterId: 1 }, name: 'chapterId' },
    ]);
  },
  // Rollback of a release never runs down() (runbook docs/runbooks/deploy.md); kept for manual use only.
  async down(db) {
    for (const name of ['userId_lastVisited', 'chapterId']) {
      await db
        .collection('chapter_reading')
        .dropIndex(name)
        // eslint-disable-next-line mish/no-dropped-rejection -- manual rollback only: the index may be gone already
        .catch(() => undefined);
    }
  },
};
