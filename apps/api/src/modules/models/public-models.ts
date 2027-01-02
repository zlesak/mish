import { Inject, Injectable } from '@nestjs/common';
import { ObjectId, type MongoClient } from 'mongodb';
import type { Readable } from 'node:stream';
import { KIT_MONGO } from '@mish/service-kit';
import { fileInfo, openDownload } from './file-store';
import { CONTENT_TYPES } from './model-file-access';
import {
  UPLOADS_COLLECTION,
  type ModelDocument,
  type ModelOrientation,
  type ModelOrigin,
  type StoredTexture,
} from './model';
import { ModelsService } from './models.service';

/** A published model as someone without an account may see it: what the viewer draws and who made the work. */
export interface PublicModel {
  readonly id: string;
  readonly name: string;
  /** The one model file the viewer loads (the converted GLB, else the original). */
  readonly fileId: string;
  readonly mainTexture: PublicTexture | null;
  readonly otherTextures: readonly PublicTexture[];
  readonly orientation: ModelOrientation | null;
  readonly origin: ModelOrigin | null;
}

export interface PublicTexture {
  readonly id: string;
  readonly name: string | null;
  readonly textureFileId: string;
  readonly csvContent: string | null;
  readonly areas: readonly { areaId: string; color: string; name: string }[];
}

export interface PublicFile {
  readonly stream: Readable;
  readonly bytes: number;
  readonly contentType: string;
  readonly sha256: string | undefined;
}

/**
 * The models of the public sample chapter, for `chapters` (index.ts, AR-03). No authorization: the caller has decided
 * that these ids belong to the sample; here only a published model with its files is ever returned, and of its files
 * only those `publishedModels` names.
 */
export abstract class PublicModels {
  abstract publishedModels(ids: readonly string[]): Promise<readonly PublicModel[]>;
  /** null: not a published model, or not one of the files its public view names. */
  abstract openFile(modelId: string, fileId: string): Promise<PublicFile | null>;
}

const texture = (t: StoredTexture): PublicTexture => ({
  id: t.id,
  name: t.name,
  textureFileId: t.textureFileId,
  csvContent: t.csvContent ?? null,
  areas: (t.areas ?? []).map((a) => ({ areaId: a.areaId, color: a.color, name: a.name })),
});

/** A whitelist copy: never a spread of the document. */
function publicModel(doc: ModelDocument): PublicModel | null {
  if (doc.state !== 'published' || doc.files === null) return null;
  const origin = doc.origin ?? null;
  return {
    id: doc._id.toHexString(),
    name: doc.name,
    fileId: doc.viewerFileId ?? doc.files.id,
    mainTexture: doc.mainTexture === null ? null : texture(doc.mainTexture),
    otherTextures: doc.otherTextures.map(texture),
    orientation: doc.orientation ?? null,
    origin: origin === null ? null : { author: origin.author, source: origin.source, license: origin.license },
  };
}

const filesOf = (model: PublicModel): string[] => [
  model.fileId,
  ...(model.mainTexture ? [model.mainTexture.textureFileId] : []),
  ...model.otherTextures.map((t) => t.textureFileId),
];

@Injectable()
export class PublicModelsImpl extends PublicModels {
  constructor(
    private readonly models: ModelsService,
    @Inject(KIT_MONGO) private readonly mongo: MongoClient,
  ) {
    super();
  }

  override async publishedModels(ids: readonly string[]): Promise<readonly PublicModel[]> {
    const docs = await Promise.all([...new Set(ids)].map((id) => this.models.get(id)));
    return docs.flatMap((doc) => (doc === null ? [] : (publicModel(doc) ?? [])));
  }

  override async openFile(modelId: string, fileId: string): Promise<PublicFile | null> {
    const doc = await this.models.get(modelId);
    const model = doc === null ? null : publicModel(doc);
    if (model === null || !filesOf(model).includes(fileId) || !/^[0-9a-f]{24}$/.test(fileId)) return null;
    const info = await fileInfo(this.mongo.db(), new ObjectId(fileId));
    if (info === null) return null;
    const upload = await this.mongo
      .db()
      .collection(UPLOADS_COLLECTION)
      .findOne<{ fileType?: string; sha256?: string }>({ _id: info._id });
    const meta = (info.metadata ?? {}) as { sha256?: string };
    return {
      stream: openDownload(this.mongo.db(), info._id as ObjectId),
      bytes: info.length,
      contentType: CONTENT_TYPES[upload?.fileType ?? ''] ?? 'application/octet-stream',
      sha256: meta.sha256 ?? upload?.sha256,
    };
  }
}
