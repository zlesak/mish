import { createHash } from 'node:crypto';
import type { Readable } from 'node:stream';
import { Inject, Injectable } from '@nestjs/common';
import type { Request } from 'express';
import { ObjectId, type MongoClient } from 'mongodb';
import {
  err,
  KIT_AUDIT,
  KIT_LOGGER,
  KIT_MONGO,
  ok,
  virusScanStep,
  VirusScanUnavailableError,
  type AppError,
  type AuditLog,
  type Logger,
  type Result,
  type VirusScanner,
} from '@mish/service-kit';
import { readImagePart } from '../../../shared/read-image-part';
import { onRequestLost, RequestLostError } from '../../../shared/request-lost';
import { VIRUS_SCANNER } from '../options';
import { checkPicture } from './check-picture';
import { MAX_PICTURE_BYTES, MAX_UNUSED_PICTURES_PER_UPLOADER, type ModelPictureDocument } from './picture';
import { picturesBucket, picturesCollection, storePicture, unusedPicturesOf } from './picture-store';

/** As for chapter images: the longest a request waits for the scan, so the answer is our 503, not the gateway's 504. */
const REQUEST_SCAN_TIMEOUT_MS = 45_000;

const TOO_LARGE: AppError = { code: 'FILE_TOO_LARGE', params: { maxMegabytes: 1 } };
const QUOTA_EXCEEDED: AppError = {
  code: 'IMAGE_QUOTA_EXCEEDED',
  params: { maxImages: MAX_UNUSED_PICTURES_PER_UPLOADER },
};

/** uploadModelPicture and the reads of a stored picture (FILE-032…034). */
@Injectable()
export class PicturesService {
  constructor(
    @Inject(KIT_MONGO) private readonly mongo: MongoClient,
    @Inject(KIT_AUDIT) private readonly audit: AuditLog,
    @Inject(KIT_LOGGER) private readonly logger: Logger,
    @Inject(VIRUS_SCANNER) private readonly scanner: VirusScanner,
  ) {}

  /** The record of `pictureId` of the model `modelId`, or null. */
  get(pictureId: string, modelId: string): Promise<ModelPictureDocument | null> {
    return picturesCollection(this.mongo.db()).findOne({ _id: pictureId, modelId });
  }

  openDownload(pictureId: string): Readable {
    return picturesBucket(this.mongo.db()).openDownloadStream(new ObjectId(pictureId));
  }

  /** A field so that a test can shorten it. */
  requestScanTimeoutMs = REQUEST_SCAN_TIMEOUT_MS;

  /**
   * One `file` part, read into memory: size, type and dimensions by content, antivirus on the original bytes (clamd down
   * → 503, nothing stored), metadata removed, stored as an unused picture of the caller.
   */
  async upload(request: Request, uploaderId: string): Promise<Result<{ pictureId: string }, AppError>> {
    if (!/^multipart\/form-data/i.test(request.headers['content-type'] ?? ''))
      return err({ code: 'REQUEST_INVALID', errors: [{ pointer: '', code: 'MULTIPART_REQUIRED' }] });
    // The part is read before the whole body: the connection may still close while the picture is being stored.
    let lost = false;
    onRequestLost(request, () => (lost = true));
    const body = await readImagePart(request, MAX_PICTURE_BYTES, TOO_LARGE);
    if (!body.ok) return body;
    const db = this.mongo.db();
    // Checked first, so a refused picture costs no scan; then again atomically when the record is written.
    if ((await unusedPicturesOf(db, uploaderId)) >= MAX_UNUSED_PICTURES_PER_UPLOADER) return err(QUOTA_EXCEEDED);
    const picture = checkPicture(body.value);
    if (picture === null) return err({ code: 'IMAGE_INVALID' });
    let scan: Awaited<ReturnType<typeof virusScanStep>>;
    try {
      scan = await virusScanStep(this.scanner, body.value, AbortSignal.timeout(this.requestScanTimeoutMs));
    } catch (e) {
      if (e instanceof VirusScanUnavailableError) return err({ code: 'SERVICE_UNAVAILABLE', retryAfterSeconds: 30 });
      throw e;
    }
    if (!scan.clean) {
      const malware = scan.verdict.verdict === 'infected';
      this.audit.record({
        action: 'virus-scan',
        outcome: 'failure',
        userId: uploaderId,
        entity: { type: 'model-picture', id: 'rejected' },
        reason: malware ? 'MALWARE_DETECTED' : 'FILE_TOO_LARGE',
        file: { sha256: createHash('sha256').update(body.value).digest('hex'), size: body.value.length },
        ...(scan.verdict.verdict === 'infected' ? { signature: scan.verdict.signature } : {}),
      });
      this.logger.warn(
        { 'event.dataset': 'mish.models', 'event.action': 'picture-rejected' },
        malware ? 'model picture infected: not stored' : 'model picture over the scan limit: not stored',
      );
      return err(malware ? { code: 'MALWARE_DETECTED' } : TOO_LARGE);
    }
    try {
      const stored = await storePicture(this.mongo, db, picture, uploaderId, () => lost);
      return stored === null ? err(QUOTA_EXCEEDED) : ok({ pictureId: stored._id });
    } catch (e) {
      if (e instanceof RequestLostError)
        return err({ code: 'REQUEST_INVALID', errors: [{ pointer: '/file', code: 'UPLOAD_INTERRUPTED' }] });
      throw e;
    }
  }
}
