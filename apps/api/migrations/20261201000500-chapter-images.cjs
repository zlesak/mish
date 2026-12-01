// Chapter images as files (#51, ADR 0007 R58, DATA-005, V11-5): indexes of `chapter_images`, then the data-URL images
// of stored chapters become files. The conversion is TypeScript in the app (apps/api/src/modules/chapters/images/
// migration.ts, compiled into dist/ of the same image), so the image checks exist once; it is loaded only when a
// chapter actually needs it, so an empty database (tests, a fresh install) never needs dist/.
//
// down() turns the images back into data URLs for a rollback to a release before v1.1. It is NOT run automatically
// (run-migrations.ts never calls down): runbook docs/runbooks/deploy.md, "Rollback přes v1.1 (obrázky kapitol)".
/* eslint-disable @typescript-eslint/no-require-imports -- a plain CommonJS migration (no build step) */
const path = require('node:path');

const helper = () => require(path.join(__dirname, '..', 'dist', 'modules', 'chapters', 'images', 'migration.js'));
/** = UP_FILTER of migration.ts (migration.test.ts compares them): chapters the conversion still has to visit. */
const PENDING = {
  $or: [
    { 'content.blocks': { $elemMatch: { type: 'image', 'data.file.url': { $regex: '^data:' } } } },
    {
      'content.blocks': {
        $elemMatch: { type: 'image', 'data.file.imageId': { $type: 'string' }, 'data.file.url': { $exists: true } },
      },
    },
  ],
};
const log = (message, fields) => console.log(JSON.stringify({ message, ...fields }));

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
    // The migration finds an image again by its content (DATA-005).
    await images.createIndex({ sha256: 1, contentType: 1 }, { name: 'sha256_type' });
    // The cleanup looks for old unused images (FILE-027).
    await images.createIndex({ created: 1 }, { name: 'created' });
    const pending = await db.collection('chapters').findOne(PENDING, { projection: { _id: 1 } });
    if (pending === null) return;
    await helper().migrateChapterImagesUp(db, log);
  },

  async down(db) {
    await helper().migrateChapterImagesDown(db, log);
  },
  PENDING,
};
