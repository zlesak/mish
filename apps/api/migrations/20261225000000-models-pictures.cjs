// Indexes of the model pictures (#674): the uploader's unused pictures (quota), a model's pictures (delete with the
// model) and the unused ones by age (cleanup).

module.exports = {
  async up(db) {
    const pictures = db.collection('models_pictures');
    await pictures.createIndex({ uploaderId: 1, modelId: 1 }, { name: 'uploader_model' });
    await pictures.createIndex({ modelId: 1, created: 1 }, { name: 'model_created' });
  },
  async down(db) {
    for (const name of ['uploader_model', 'model_created']) await db.collection('models_pictures').dropIndex(name);
  },
};
