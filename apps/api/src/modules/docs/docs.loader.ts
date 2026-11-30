import { Inject, Injectable } from '@nestjs/common';
import type { Request } from 'express';
import type { Principal, ResourceFacts, ResourceLoader } from '@mish/service-kit';
import { DocsStore, mayRead } from './docs.store';

/** entry-role / not-entry-role (permissions.yaml): the caller has a role of the guide, or none of them. */
const roleConditions = (readable: boolean) => ({ 'entry-role': readable, 'not-entry-role': !readable });

/**
 * A token without any MISH role matches no cell, so the engine would answer 403 for an existing guide and 404 for an
 * unknown one (an existence oracle, DEVCR M2-14a MINOR 8). Such a caller gets "not found" for everything.
 */
const hasRole = (principal: Principal) => principal.roles.size > 0;

/** getDocsGuide: an unknown, planned or malformed id is not found (DOC-007), before any role is compared. */
@Injectable()
export class GuideLoader implements ResourceLoader {
  constructor(@Inject(DocsStore) private readonly store: DocsStore) {}

  async load(request: Request, principal: Principal): Promise<ResourceFacts | undefined> {
    const guide = this.store.guide(String(request.params['guideId'] ?? ''));
    if (guide === undefined || !hasRole(principal)) return undefined;
    return {
      entity: guide,
      conditions: roleConditions(mayRead(guide.roles, principal)),
      audit: { type: 'docs-guide', id: guide.id },
    };
  }
}

/**
 * getDocsImage: only an exact file name some guide shows exists; it is readable when the caller may read one of
 * those guides. The name is a map key, never part of a path.
 */
@Injectable()
export class ImageLoader implements ResourceLoader {
  constructor(@Inject(DocsStore) private readonly store: DocsStore) {}

  async load(request: Request, principal: Principal): Promise<ResourceFacts | undefined> {
    const image = this.store.image(String(request.params['fileName'] ?? ''));
    if (image === undefined || !hasRole(principal)) return undefined;
    return {
      entity: image,
      conditions: roleConditions(image.guides.some((guide) => mayRead(guide.roles, principal))),
      audit: { type: 'docs-image', id: image.file.slice(image.file.lastIndexOf('/') + 1) },
    };
  }
}
