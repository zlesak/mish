import { Inject, Injectable } from '@nestjs/common';
import type { Response } from 'express';
import { ObjectId, type MongoClient } from 'mongodb';
import {
  AuditLog,
  conditionHolds,
  KIT_AUDIT,
  KIT_MONGO,
  ProblemException,
  type Principal,
  type ResourceFacts,
} from '@mish/service-kit';
import { sendDownload } from '../../shared/send-download';
import { fileInfo, openDownload } from './file-store';
import { idSchema, previousFileIds, UPLOADS_COLLECTION, type ModelDocument } from './model';
import { PicturesService } from './pictures/pictures.service';

/** FILE-016/017/018: `attachment`, an ASCII fallback without quotes and the exact name in `filename*` (RFC 5987). */
export function contentDisposition(name: string | null): string {
  if (name === null || name === '') return 'attachment';
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  const encoded = encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

export const CONTENT_TYPES: Readonly<Record<string, string>> = {
  glb: 'model/gltf-binary',
  obj: 'model/obj',
  jpeg: 'image/jpeg',
  png: 'image/png',
  csv: 'text/csv; charset=utf-8',
};

/** `current` and `older` may be read; the others are the audit reason of the refusal. */
export type FileGrant = 'current' | 'older' | 'FILE_NOT_IN_SNAPSHOT' | 'FILE_NOT_IN_MODEL';

/** Whether the caller, who may read the model, may read this file of it (FILE-019, FILE-028). */
export function grantOfFile(resource: ResourceFacts, principal: Principal, fileId: string): FileGrant {
  const doc = resource.entity as ModelDocument;
  if (doc.fileIds.includes(fileId)) return 'current';
  if (!previousFileIds(doc).includes(fileId)) return 'FILE_NOT_IN_MODEL';
  const allowed =
    principal.roles.has('teacher') ||
    principal.roles.has('admin') ||
    conditionHolds('attempt-snapshot', principal, resource);
  return allowed ? 'older' : 'FILE_NOT_IN_SNAPSHOT';
}

/**
 * The files of a model the guard has let the caller read: which of them the caller gets, the audit of a refusal and the
 * answer with its headers.
 */
@Injectable()
export class ModelFileAccess {
  constructor(
    private readonly pictures: PicturesService,
    @Inject(KIT_MONGO) private readonly mongo: MongoClient,
    @Inject(KIT_AUDIT) private readonly audit: AuditLog,
  ) {}

  /**
   * FILE-033: the model's current picture for whoever may read the model (the guard decided, D7 included). Any other id
   * is 404, like a missing one. A new picture has a new id, so the answer is cached like the model's files.
   */
  async picture(resource: ResourceFacts, requested: unknown, res: Response): Promise<void> {
    const doc = resource.entity as ModelDocument;
    const id = doc._id.toHexString();
    const pictureId = idSchema.safeParse(requested);
    if (!pictureId.success)
      throw new ProblemException({ code: 'REQUEST_INVALID', errors: [{ parameter: 'pictureId', code: 'PATTERN' }] });
    const picture = doc.picture?.id === pictureId.data ? await this.pictures.get(pictureId.data, id) : null;
    if (picture === null) {
      this.audit.record({
        action: 'download',
        outcome: 'denied',
        entity: { type: 'model', id, name: doc.name },
        reason: 'NOT_FOUND',
        permissions: ['model.read-published', 'model.read-draft'],
      });
      throw new ProblemException({ code: 'NOT_FOUND' });
    }
    res.status(200);
    res.setHeader('Content-Type', picture.contentType);
    res.setHeader('Content-Length', String(picture.bytes));
    res.setHeader('Content-Disposition', 'inline');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('ETag', `"${picture.sha256}"`);
    res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
    sendDownload(this.pictures.openDownload(picture._id), res);
  }

  /**
   * FILE-019 / T-B4-06: the file must belong to the tree of the model in the path, which the caller may read (the
   * guard checked the model, D7 included). A file outside the tree is 404, like a missing one, and audited as
   * download/denied (AUD-009). Content-addressed: ETag = SHA-256, immutable private caching (R16).
   *
   * FILE-028 (R64, S8): a file of an OLDER tree of this model (MOD-020) only for a teacher or an admin (who read the
   * model through model.read-*, unconditional for them) or a caller whose attempt or result snapshot names exactly this
   * file (`attempt-snapshot`, model.read-previous-tree). The guard lets a student through model.read-published for any
   * file of a published model, so the older-tree rule is decided here; anyone else gets the same 404 + audit.
   */
  async file(resource: ResourceFacts, principal: Principal, requested: unknown, res: Response): Promise<void> {
    const doc = resource.entity as ModelDocument;
    const fileId = idSchema.safeParse(requested);
    // FILE-014: refused before the store is touched.
    if (!fileId.success)
      throw new ProblemException({ code: 'REQUEST_INVALID', errors: [{ parameter: 'fileId', code: 'PATTERN' }] });
    const grant = grantOfFile(resource, principal, fileId.data);
    const current = grant === 'current';
    const allowed = current || grant === 'older';
    const info = allowed ? await fileInfo(this.mongo.db(), new ObjectId(fileId.data)) : null;
    if (info === null) {
      this.audit.record({
        action: 'download',
        outcome: 'denied',
        entity: { type: 'model', id: doc._id.toHexString(), name: doc.name },
        reason: grant === 'current' || grant === 'older' ? 'NOT_FOUND' : grant,
        permissions: ['model.read-published', 'model.read-draft', 'model.read-previous-tree'],
      });
      throw new ProblemException({ code: 'NOT_FOUND' });
    }
    const node = current
      ? findNode(doc.files, fileId.data)
      : (doc.previousTrees ?? []).map((t) => findNode(t.files, fileId.data)).find((n) => n !== undefined);
    const meta = (info.metadata ?? {}) as { sha256?: string };
    const upload = await this.mongo
      .db()
      .collection(UPLOADS_COLLECTION)
      .findOne<{ fileType?: string; sha256?: string }>({ _id: info._id });
    const sha = meta.sha256 ?? upload?.sha256;
    res.status(200);
    res.setHeader('Content-Type', CONTENT_TYPES[upload?.fileType ?? ''] ?? 'application/octet-stream');
    res.setHeader('Content-Length', String(info.length));
    res.setHeader('Content-Disposition', contentDisposition(node?.name ?? null));
    if (sha !== undefined) res.setHeader('ETag', `"${sha}"`);
    res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
    sendDownload(openDownload(this.mongo.db(), info._id as ObjectId), res);
  }
}

function findNode(tree: ModelDocument['files'], id: string): { name: string | null } | undefined {
  const walk = (n: NonNullable<ModelDocument['files']>): { name: string | null } | undefined =>
    n.id === id ? n : n.relatedFiles.map(walk).find((x) => x !== undefined);
  return tree === null ? undefined : walk(tree);
}
