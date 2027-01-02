import { Inject, Injectable } from '@nestjs/common';
import { ObjectId, type ClientSession, type Collection, type Db, type MongoClient } from 'mongodb';
import { err, KIT_MONGO, ok, type AppError, type ProblemFieldError, type Result } from '@mish/service-kit';
import { checkFileTree, checkMainTexture, checkReplacements, uploadIdsOf, type InputFileDesc } from '@mish/model-files';
import { toObjectId, UPLOADS_COLLECTION, type ModelDocument, type UploadDocument } from './model';

/** Which uploads a file tree of a model may name, and their reservation for the model that saves it (R30). */
@Injectable()
export class UploadReservations {
  constructor(@Inject(KIT_MONGO) private readonly mongo: MongoClient) {}

  private uploads(db: Db = this.mongo.db()): Collection<UploadDocument> {
    return db.collection<UploadDocument>(UPLOADS_COLLECTION);
  }

  /**
   * R30: the tree must name the caller's own checked, unused uploads – or, replacing files (MOD-022), files of the
   * model's current tree, which stay. Unknown, foreign, failed or used → 422 UPLOAD_UNKNOWN; still checking → 409
   * FILE_SCAN_PENDING. Reserves the new uploads for `modelId` in the session; kept files are the model's already.
   */
  async reserve(
    tree: InputFileDesc,
    owner: string,
    modelId: string,
    session: ClientSession,
    current: ModelDocument | null = null,
  ): Promise<Result<Map<string, UploadDocument>, AppError>> {
    const checked = await this.check(tree, owner, session, current);
    if (!checked.ok) return checked;
    const usable = checked.value;
    const fresh = [...usable.values()].filter((u) => u.modelId === null).map((u) => u._id);
    // Reserve: a concurrent createModel with the same uploads finds them used (conditional write).
    const reserved = await this.uploads().updateMany(
      { _id: { $in: fresh }, ownerId: owner, modelId: null, state: 'clean' },
      { $set: { modelId } },
      { session },
    );
    if (reserved.modifiedCount !== fresh.length)
      return err({ code: 'VALIDATION_FAILED', errors: [{ pointer: '/files', code: 'UPLOAD_UNKNOWN' }] });
    return ok(usable);
  }

  /**
   * R30 without reserving (reserve, previewModelImpact): the tree names the caller's own checked, unused
   * uploads in a valid structure. Unknown, foreign, failed or used → 422 UPLOAD_UNKNOWN; checking → 409.
   *
   * MOD-022 (#244): with `current` (updateModel, previewModelImpact) a node may also name a file of that model's
   * current tree, whoever uploaded it (an admin edits a teacher's model): it stays. Never the converted GLB (it is
   * derived from the model file, not a node), a file of an older tree only (MOD-020) or of another model.
   */
  async check(
    tree: InputFileDesc,
    owner: string,
    session?: ClientSession,
    current: ModelDocument | null = null,
  ): Promise<Result<Map<string, UploadDocument>, AppError>> {
    const ids = uploadIdsOf(tree);
    const oids = ids.map(toObjectId).filter((o): o is ObjectId => o !== null);
    const modelId = current?._id.toHexString() ?? null;
    const keepable = new Set(current === null ? [] : current.fileIds.filter((f) => f !== current.viewerFileId));
    const found = await this.uploads()
      .find(
        modelId === null
          ? { _id: { $in: oids }, ownerId: owner }
          : { _id: { $in: oids }, $or: [{ ownerId: owner }, { modelId }] },
        session === undefined ? {} : { session },
      )
      .toArray();
    const kept = (u: UploadDocument) =>
      modelId !== null &&
      u.modelId === modelId &&
      keepable.has(u._id.toHexString()) &&
      (u.state === 'clean' || u.state === 'retained');
    const usable = new Map(
      found
        .filter(
          (u) =>
            (u.ownerId === owner && u.modelId === null && (u.state === 'clean' || u.state === 'checking')) || kept(u),
        )
        .map((u) => [u._id.toHexString(), u]),
    );
    const findings = [
      ...checkFileTree(tree, (id) => {
        const u = usable.get(id);
        // A file still checking has no type yet: its role is checked when it is clean (here it is 409 anyway).
        return u === undefined ? undefined : { fileType: u.fileType ?? 'glb', fileName: u.fileName };
      }),
      ...checkMainTexture(tree),
      ...checkReplacements(tree, current?.files ?? null),
    ];
    const errors: ProblemFieldError[] = findings.map((f) => ({
      pointer: f.pointer ?? '/files',
      code: f.code,
      ...(f.params === undefined ? {} : { params: f.params }),
    }));
    const pending = [...usable.values()].filter((u) => u.state === 'checking');
    if (errors.some((e) => e.code === 'UPLOAD_UNKNOWN')) return err({ code: 'VALIDATION_FAILED', errors });
    if (pending.length > 0)
      return err({ code: 'FILE_SCAN_PENDING', params: { fileNames: pending.map((u) => u.fileName) } });
    if (errors.length > 0) return err({ code: 'VALIDATION_FAILED', errors });
    return ok(usable);
  }
}
