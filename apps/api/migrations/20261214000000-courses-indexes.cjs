// Indexes of courses (PV-3, ADR 0009 R85, R86; CRS-005, CRS-025…032). createIndex with the same spec is a no-op, so
// this is idempotent. Indexes only (D8: the app has no data, no data migration, no down()).
// - courses_courses ownerIds + nameKey: listCourses?mine (a teacher's courses sorted by name) and the CRS-031 count.
// - courses_courses nameKey: listCourses of a teacher / admin (all courses, Q10 A) sorted by name.
// - courses_courses state + chapterIds: listCourses of a student and ?visible (published courses with a readable chapter).
// - courses_courses chapterIds: listCourses?chapterId ("Další kapitola", NAV-009).
// - courses_courses accessGrants.target.groupId: deleteGroup removes course grants to the group.
// - chapters accessGrants.origin.courseId: the course-grants consumer finds the chapters that still hold a course's
//   inherited grants (a removed chapter, a deleted course, CRS-027, CRS-028).
// - chapters_courses chapterIds: changeChapterOwner finds the courses that hold the chapter (CRS-029).
// - chapters_courses expiresAt: TTL of course tombstones (7 days, docs/events.md, CRS-028); live projections have none.
module.exports = {
  async up(db) {
    await db.collection('courses_courses').createIndexes([
      { key: { ownerIds: 1, nameKey: 1, _id: 1 }, name: 'ownerIds_nameKey' },
      { key: { nameKey: 1, _id: 1 }, name: 'nameKey' },
      { key: { state: 1, chapterIds: 1 }, name: 'state_chapterIds' },
      { key: { chapterIds: 1 }, name: 'chapterIds' },
      { key: { 'accessGrants.target.groupId': 1 }, name: 'accessGrants_groupId' },
    ]);
    await db
      .collection('chapters')
      .createIndex({ 'accessGrants.origin.courseId': 1 }, { name: 'accessGrants_courseId' });
    await db.collection('chapters_courses').createIndexes([
      { key: { chapterIds: 1 }, name: 'chapterIds' },
      { key: { expiresAt: 1 }, name: 'expiresAt_ttl', expireAfterSeconds: 0 },
    ]);
  },
};
