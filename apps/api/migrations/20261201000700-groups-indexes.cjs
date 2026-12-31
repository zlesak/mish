// Indexes of the `courses` module's groups and of the chapters' group guards (V11-7, ADR 0007 R60–R62). createIndex
// with the same spec is a no-op, so this is idempotent.
// - courses_groups.memberIds: CoursesPublicApi.groupIdsOf runs on every chapter read that can depend on a group (CRS-016).
// - courses_groups.joinCode.hash: unique, so a join code finds its group in one query and two groups never share a code
//   (R62, CRS-017); partial, because groups without a code have none.
// - courses_groups ownerId + nameKey: listGroups of a teacher (own groups, Q14 B) sorted by name.
// - courses_join_attempts.expiresAt: TTL, the failed-attempt record goes an hour after the last attempt (CRS-018).
// - chapters_groups.expiresAt: TTL of the group guards and tombstones (7 days, docs/events.md, CRS-020).
module.exports = {
  async up(db) {
    await db.collection('courses_groups').createIndexes([
      { key: { memberIds: 1 }, name: 'memberIds' },
      {
        key: { 'joinCode.hash': 1 },
        name: 'joinCode_hash',
        unique: true,
        partialFilterExpression: { 'joinCode.hash': { $type: 'string' } },
      },
      { key: { ownerId: 1, nameKey: 1, _id: 1 }, name: 'ownerId_nameKey' },
      { key: { nameKey: 1, _id: 1 }, name: 'nameKey' },
    ]);
    await db
      .collection('courses_join_attempts')
      .createIndexes([{ key: { expiresAt: 1 }, name: 'expiresAt_ttl', expireAfterSeconds: 0 }]);
    await db
      .collection('chapters_groups')
      .createIndexes([{ key: { expiresAt: 1 }, name: 'expiresAt_ttl', expireAfterSeconds: 0 }]);
  },
  // Rollback of a release never runs down() (runbook docs/runbooks/deploy.md); kept for manual use only.
  async down(db) {
    for (const name of ['memberIds', 'joinCode_hash', 'ownerId_nameKey', 'nameKey'])
      await db
        .collection('courses_groups')
        .dropIndex(name)
        // eslint-disable-next-line mish/no-dropped-rejection -- manual rollback only: the index may be gone already
        .catch(() => undefined);
    await db
      .collection('courses_join_attempts')
      .dropIndex('expiresAt_ttl')
      // eslint-disable-next-line mish/no-dropped-rejection -- manual rollback only: the index may be gone already
      .catch(() => undefined);
    await db
      .collection('chapters_groups')
      .dropIndex('expiresAt_ttl')
      // eslint-disable-next-line mish/no-dropped-rejection -- manual rollback only: the index may be gone already
      .catch(() => undefined);
  },
};
