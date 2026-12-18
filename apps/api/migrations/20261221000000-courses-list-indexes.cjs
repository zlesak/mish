// Indexes of the course listing's filters and sorts (#449: Stav, "Nejnovější", "Naposledy upravené", as the chapters'
// listing). createIndex with the same spec is a no-op, so this is idempotent. Indexes only (D8: the app has no data, no
// data migration, no down()).
// - state + nameKey: `state=` of a teacher / admin (all courses) sorted by name.
// - created / updated: all courses (a teacher's "Všechny kurzy", the admin) sorted by the newest or last updated.
// - ownerIds + created / updated: a teacher's own courses (`mine=true`) sorted the same way.
// The student's list (published with a readable chapter) stays on state_chapterIds (20261214000000-courses-indexes).
module.exports = {
  async up(db) {
    await db.collection('courses_courses').createIndexes([
      { key: { state: 1, nameKey: 1, _id: 1 }, name: 'state_nameKey' },
      { key: { created: -1, _id: -1 }, name: 'created' },
      { key: { updated: -1, _id: -1 }, name: 'updated' },
      { key: { ownerIds: 1, created: -1, _id: -1 }, name: 'ownerIds_created' },
      { key: { ownerIds: 1, updated: -1, _id: -1 }, name: 'ownerIds_updated' },
    ]);
  },
};
