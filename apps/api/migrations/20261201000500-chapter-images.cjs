// Chapter images as files (#51, ADR 0007 R58, V11-5): indexes of `chapter_images`. The data-URL images of stored
// chapters are not converted: the app never ran with data, so there is nothing to convert (D8, #234 T4).

module.exports = {
  async up(db) {
    const images = db.collection('chapter_images');
    // Idempotency of uploadChapterImage: one image per (uploader, Idempotency-Key); keyless uploads are not indexed.
    await images.createIndex(
      { uploaderId: 1, key: 1 },
      { name: 'uploader_key_unique', unique: true, partialFilterExpression: { key: { $type: 'string' } } },
    );
    // Linking on every chapter save and the chapter-image access check (FILE-026, FILE-027).
    await images.createIndex({ chapterIds: 1 }, { name: 'chapter_ids' });
    // The cleanup looks for old unused images (FILE-027).
    await images.createIndex({ created: 1 }, { name: 'created' });
  },
};
