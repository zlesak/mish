import { Body, Controller, Get, HttpCode, Inject, Param, Post, Put, Query, UseInterceptors } from '@nestjs/common';
import type { MongoClient } from 'mongodb';
import type { z } from 'zod';
import {
  CurrentPrincipal,
  KIT_MONGO,
  LoadedResource,
  Operation,
  ProblemException,
  unwrap,
  ZodBody,
  type Principal,
  type ResourceFacts,
} from '@mish/service-kit';
import type { ChapterDocument, ChapterView } from '../chapter';
import { ChapterLoader } from '../chapter.loader';
import { ChaptersService } from '../chapters.service';
import { OwnerDirectory } from '../ports';
import {
  currentFacts,
  restoreQuerySchema,
  versionLabelSchema,
  versionListQuerySchema,
  versionNumberSchema,
  type ChapterVersionSummaryView,
  type ChapterVersionView,
  type VersionFacts,
  type VersionLabelInput,
} from './version';
import { findVersion, listVersions } from './versions';
import { OwnerNamesInterceptor } from '../../users';

/** A query or path parameter of the wrong shape: 400 REQUEST_INVALID naming it (after authorization, like the body). */
function parse<S extends z.ZodType>(schema: S, raw: unknown, parameter?: string): z.output<S> {
  const parsed = schema.safeParse(raw);
  if (parsed.success) return parsed.data;
  throw new ProblemException({
    code: 'REQUEST_INVALID',
    errors: parsed.error.issues.map((i) => ({
      parameter: parameter ?? String(i.path[0] ?? ''),
      code: i.code.toUpperCase(),
    })),
  });
}

const chapterOf = (resource: ResourceFacts) => resource.entity as ChapterDocument;

/**
 * The version history of a chapter (PV-13, #54, docs/api/chapter.yaml, ADR 0009 R92). Every route is a matrix
 * operation on the chapter's loader: `chapter.read-history` and `chapter.restore-version` are the owner's and the
 * admin's, their `-collaborator` actions a co-author's (`edit`, ADR 0010 R106, #394; CH-044, CH-046: another teacher
 * and a `share` collaborator 403, a student 403 ROLE_REQUIRED, a missing chapter 404). A restore is decided again
 * inside its write (T-B7-15).
 */
@Controller('chapters/:chapterId/versions')
export class ChapterVersionsController {
  constructor(
    @Inject(KIT_MONGO) private readonly mongo: MongoClient,
    private readonly chapters: ChaptersService,
    private readonly owners: OwnerDirectory,
  ) {}

  @Get()
  @Operation('listChapterVersions', { load: ChapterLoader })
  async list(
    @LoadedResource() resource: ResourceFacts,
    @Query() raw: Record<string, unknown>,
  ): Promise<{
    total: number;
    page: number;
    elements: ChapterVersionSummaryView[];
    current: ChapterVersionSummaryView;
  }> {
    const { page, size } = parse(versionListQuerySchema, raw);
    const chapter = chapterOf(resource);
    const { total, elements } = await listVersions(this.mongo.db(), chapter._id, page, size);
    const current = currentFacts(chapter);
    const names = await this.names([current, ...elements]);
    return { total, page, elements: elements.map((v) => summary(v, names)), current: summary(current, names) };
  }

  @Get(':versionNumber')
  @Operation('getChapterVersion', { load: ChapterLoader })
  async get(
    @LoadedResource() resource: ResourceFacts,
    @Param('versionNumber') rawNumber: string,
  ): Promise<ChapterVersionView> {
    const number = parse(versionNumberSchema, rawNumber, 'versionNumber');
    const version = await findVersion(this.mongo.db(), chapterOf(resource)._id, number);
    if (version === null) throw new ProblemException({ code: 'NOT_FOUND' });
    const names = await this.names([version]);
    const { description, content, mainModelId, subchapterModels, mainAreas } = version;
    return { ...summary(version, names), description, content, mainModelId, subchapterModels, mainAreas };
  }

  @Put(':versionNumber/label')
  @Operation('setChapterVersionLabel', {
    load: ChapterLoader,
    audit: { action: 'chapter.version-label', entity: 'chapter' },
  })
  async label(
    @LoadedResource() resource: ResourceFacts,
    @Param('versionNumber') rawNumber: string,
    @Body(new ZodBody(versionLabelSchema)) body: VersionLabelInput,
    @CurrentPrincipal() principal: Principal,
  ): Promise<ChapterVersionSummaryView> {
    const number = parse(versionNumberSchema, rawNumber, 'versionNumber');
    const facts = unwrap(await this.chapters.labelVersion(chapterOf(resource), number, body.label, principal));
    return summary(facts, await this.names([facts]));
  }

  @Post(':versionNumber/restore')
  @HttpCode(200)
  @UseInterceptors(OwnerNamesInterceptor)
  @Operation('restoreChapterVersion', {
    load: ChapterLoader,
    idempotency: 'optional',
    audit: { action: 'chapter.restore', entity: 'chapter' },
  })
  async restore(
    @LoadedResource() resource: ResourceFacts,
    @Param('versionNumber') rawNumber: string,
    @Query() raw: Record<string, unknown>,
    @CurrentPrincipal() principal: Principal,
  ): Promise<ChapterView> {
    const number = parse(versionNumberSchema, rawNumber, 'versionNumber');
    const { version } = parse(restoreQuerySchema, raw);
    return unwrap(await this.chapters.restore(chapterOf(resource), number, version, principal));
  }

  /** The savers' display names (null = unknown or erased, #110). */
  private names(versions: readonly Pick<VersionFacts, 'savedBy'>[]): Promise<ReadonlyMap<string, string>> {
    const ids = [...new Set(versions.map((v) => v.savedBy))];
    return ids.length === 0 ? Promise.resolve(new Map()) : this.owners.displayNames(ids);
  }
}

function summary(v: VersionFacts, names: ReadonlyMap<string, string>): ChapterVersionSummaryView {
  return {
    version: v.version,
    savedAt: v.savedAt.toISOString(),
    savedBy: { id: v.savedBy, name: names.get(v.savedBy) ?? null },
    name: v.name,
    label: v.label,
    changes: v.changes,
  };
}
