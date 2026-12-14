// Index of the heatmap of area selections (PV-9, #326, ADR 0009 R90; AN-069). The heatmap reads the picks of ONE texture
// of a model in ONE version and context: `o.t: 'model-area'`, `o.p` = the model, `o.id` = the texture, `c.modelVersion`,
// `c.quizId` (missing = the model detail), `stored` before the daily cut-off (round 3). `parent_objectType` (20261203000400) would find every pick of the model, of all
// its textures and versions; this one goes straight to the version asked about. Partial: only picks carry it. Index only
// (D8: no data to migrate, no down()). createIndex with the same spec is a no-op.
module.exports = {
  async up(db) {
    await db.collection('analytics_statements').createIndexes([
      {
        key: { 'o.p': 1, 'o.id': 1, 'c.modelVersion': 1, 'c.quizId': 1, stored: 1 },
        name: 'model_area_heatmap',
        partialFilterExpression: { 'o.t': 'model-area' },
      },
    ]);
  },
};
