import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { ObjectId, type MongoClient } from 'mongodb';
import { err, KIT_MONGO, ok, type AppError, type Principal, type Result } from '@mish/service-kit';
import {
  areasOf,
  draftTextures,
  relinkTextures,
  replacedFiles,
  type AreaMapping,
  type InputFileDesc,
  type RelinkReport,
  type TextureDrafts,
} from '@mish/model-files';
import { readAll } from './file-store';
import { MAX_IMPACT_ITEMS, quizImpacts, type QuizImpact } from './impact';
import type { ImpactInput, ModelDocument } from './model';
import { ModelChapterAreaLinks, ModelQuizQuestions, type ChapterAreaLinkLoss } from './ports';
import { distinctCsvIds, MAX_PREVIEW_CSV_FILES, readCsvs, storedTree } from './tree-files';
import { UploadReservations } from './upload-reservations';

/** model.yaml `maxItems` of `relinked`, `removed` and `added`. */
const MAX_RELINK_ITEMS = 1000;

/** MOD-031: the 422 for `areaMapping` entries that are not "a removed area → a new area of the same texture". */
const mappingInvalid = (errors: readonly { readonly index: number }[]): AppError => ({
  code: 'VALIDATION_FAILED',
  errors: errors.map((e) => ({ pointer: `/areaMapping/${e.index}`, code: 'AREA_MAPPING_INVALID' })),
});

/**
 * What a replacement of a model's files would do to the quizzes and chapters that use it (MOD-019), before anything is
 * saved; updateModel asks it whether a manual area mapping applies (MOD-031).
 */
@Injectable()
export class ModelImpactPreview {
  constructor(
    @Inject(KIT_MONGO) private readonly mongo: MongoClient,
    private readonly reservations: UploadReservations,
    // Ports of `quizzes` and `chapters` (ports.ts): optional so a test may build ModelsModule alone; the preview
    // refuses without them instead of reporting "no impact".
    @Optional() @Inject(ModelQuizQuestions) private readonly quizQuestions?: ModelQuizQuestions,
    @Optional() @Inject(ModelChapterAreaLinks) private readonly chapterLinks?: ModelChapterAreaLinks,
  ) {}

  /**
   * previewModelImpact (R63): the proposed tree is checked like updateModel checks it (the caller's own checked uploads,
   * FILE-005; checking → 409 FILE_SCAN_PENDING) and its CSVs are read straight from the uploads, so the impact is known
   * before anything is saved or processed. Nothing is written or reserved.
   */
  async preview(
    doc: ModelDocument,
    input: ImpactInput,
    principal: Principal,
  ): Promise<Result<{ quizzes: QuizImpact[]; chapters: ChapterAreaLinkLoss[] } & RelinkReport, AppError>> {
    if (this.quizQuestions === undefined || this.chapterLinks === undefined)
      throw new Error('previewModelImpact: the quizzes or chapters port is not provided');
    const drafts = await this.proposedTextures(doc, input.files, principal);
    if (!drafts.ok) return drafts;
    // MOD-030 / MOD-032: the same pairing model-processing will apply; a new area gets a placeholder id that no
    // question or link can name, so only what has no pair is reported as lost. PV-7 (MOD-031): with the manual mapping
    // the form will send, a mapped area keeps its id here too; an invalid entry is refused as updateModel refuses it.
    let n = 0;
    const areaMapping = input.areaMapping ?? [];
    const relink = relinkTextures(doc, drafts.value, { newId: () => `preview-${++n}`, areaMapping });
    if (relink.mappingErrors.length > 0) return err(mappingInvalid(relink.mappingErrors));
    const after = areasOf(relink);
    const before = areasOf(doc);
    const modelId = doc._id.toHexString();
    const [uses, links] = await Promise.all([
      this.quizQuestions.textureQuestionsUsing(modelId),
      this.chapterLinks.areaLinksLost(modelId, before, after),
    ]);
    const cap = <T>(list: readonly T[]) => list.slice(0, MAX_RELINK_ITEMS);
    return ok({
      quizzes: quizImpacts(uses, before, after),
      chapters: links
        .filter((l) => l.links > 0)
        .slice(0, MAX_IMPACT_ITEMS)
        .map((l) => ({ chapterId: l.chapterId, name: l.name, links: l.links })),
      relinked: cap(relink.report.relinked),
      removed: cap(relink.report.removed),
      added: cap(relink.report.added),
    });
  }

  /**
   * The textures of a proposed tree before ids (previewModelImpact, updateModel with areaMapping): the tree is checked
   * like updateModel checks it (the caller's own checked uploads, FILE-005; checking → 409 FILE_SCAN_PENDING) and its
   * CSVs are read straight from the uploads, at most MAX_PREVIEW_CSV_FILES distinct ones (DEVCR-V11-9 MAJOR-1).
   */
  private async proposedTextures(
    doc: ModelDocument,
    files: InputFileDesc,
    principal: Principal,
  ): Promise<Result<TextureDrafts, AppError>> {
    if (distinctCsvIds(files).length > MAX_PREVIEW_CSV_FILES)
      return err({
        code: 'VALIDATION_FAILED',
        errors: [{ pointer: '/files', code: 'CSV_FILE_COUNT', params: { max: MAX_PREVIEW_CSV_FILES } }],
      });
    const checked = await this.reservations.check(files, principal.sub, undefined, doc);
    if (!checked.ok) return checked;
    const db = this.mongo.db();
    const csv = await readCsvs(files, checked.value, (id) => readAll(db, new ObjectId(id)), new Set(doc.fileIds));
    if (!csv.ok) return csv;
    return ok(
      draftTextures(
        storedTree(files, checked.value),
        (id) => csv.value.get(id) ?? null,
        (id) => checked.value.get(id)?.fileName ?? null,
        replacedFiles(files),
      ),
    );
  }

  /** MOD-031: why `areaMapping` cannot apply to the replacement with `files` (null = it can). */
  async mappingError(
    doc: ModelDocument,
    files: InputFileDesc | undefined,
    areaMapping: readonly AreaMapping[],
    principal: Principal,
  ): Promise<AppError | null> {
    if (files === undefined)
      return { code: 'VALIDATION_FAILED', errors: [{ pointer: '/areaMapping', code: 'AREA_MAPPING_INVALID' }] };
    const drafts = await this.proposedTextures(doc, files, principal);
    if (!drafts.ok) return drafts.error;
    const { mappingErrors } = relinkTextures(doc, drafts.value, { newId: randomUUID, areaMapping });
    return mappingErrors.length === 0 ? null : mappingInvalid(mappingErrors);
  }
}
