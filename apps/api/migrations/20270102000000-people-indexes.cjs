// Index of the search for a person (#1061): it serves the order of searchPeople's results by name only, the match of a
// part of the name or login still reads every known user. createIndex with the same spec is a no-op, so this is
// idempotent. Indexes only (D8: the app has no data, no data migration, no
// down()). What one person owns is read through the listings' existing owner indexes.
module.exports = {
  async up(db) {
    await db.collection('users').createIndexes([{ key: { nameKey: 1, _id: 1 }, name: 'nameKey' }]);
  },
};
