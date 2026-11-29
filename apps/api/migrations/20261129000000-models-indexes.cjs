// Indexes of the `models` module (M2-4, ADR 0005 R27/R30). createIndex with the same spec is a no-op, so the migration
// is idempotent on its own. All collections start empty in v1 (D8), so the builds are instant; a later index on a full
// collection belongs in its own migration (runbook docs/runbooks/deploy.md, `up --wait` and long builds).
module.exports = {
  async up(db) {
    const models = db.collection('models_models');
    await models.createIndex({ nameKey: 1 }, { name: 'nameKey' });
    await models.createIndex({ state: 1, nameKey: 1 }, { name: 'state_nameKey' });
    await models.createIndex({ created: -1 }, { name: 'created' });
    await models.createIndex({ updated: -1 }, { name: 'updated' });
    await models.createIndex({ ownerId: 1 }, { name: 'ownerId' });
    await models.createIndex({ 'usage.chapters.id': 1 }, { name: 'usage_chapter' });

    const uploads = db.collection('models_uploads');
    // Idempotency of uploadModelFile: one upload per (owner, Idempotency-Key); a concurrent repeat loses the insert.
    await uploads.createIndex({ ownerId: 1, key: 1 }, { name: 'owner_key_unique', unique: true });
    await uploads.createIndex({ modelId: 1 }, { name: 'modelId' });
    // Not a TTL index: removing an upload also removes its GridFS file, which the cleanup task does (AS-06).
    await uploads.createIndex({ expiresAt: 1 }, { name: 'expiresAt' });

    // Usage projection: tombstones of deleted chapters expire after 7 days (docs/events.md).
    await db.collection('models_usage').createIndex({ expireAt: 1 }, { name: 'tombstone_ttl', expireAfterSeconds: 0 });
  },
  async down(db) {
    for (const [collection, names] of [
      ['models_models', ['nameKey', 'state_nameKey', 'created', 'updated', 'ownerId', 'usage_chapter']],
      ['models_uploads', ['owner_key_unique', 'modelId', 'expiresAt']],
      ['models_usage', ['tombstone_ttl']],
    ])
      for (const name of names) await db.collection(collection).dropIndex(name);
  },
};
