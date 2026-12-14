import { Injectable } from '@nestjs/common';
import type { ResourceFacts, ResourceLoader } from '@mish/service-kit';

/**
 * checkOrder step "load" for importChapterFromMoodle (PV-12, R93). The target (`targetChapterId`) is a part of the
 * multipart body, which the guard must not read (the archive behind it is streamed), so there is nothing to load here:
 * the guard can only gate by role. The facts below let each role that has ANY allow cell of the operation through
 * (teacher: chapter.import-moodle, admin: chapter.import-moodle-existing); the module then decides each action itself,
 * on the real target, before anything is stored (`MoodleImportService.authorize`) and again when the result is written
 * (S9). A student never gets here (role gate, 403 ROLE_REQUIRED).
 */
@Injectable()
export class ImportGateLoader implements ResourceLoader {
  load(): Promise<ResourceFacts> {
    return Promise.resolve({ conditions: { 'import-target': true }, audit: { type: 'chapter' } });
  }
}
