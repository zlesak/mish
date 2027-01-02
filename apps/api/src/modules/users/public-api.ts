import { Injectable } from '@nestjs/common';
import type { Role } from '@mish/service-kit';
import { UsersService, type UserProfile } from './users.service';

/**
 * Public API of `users` for other modules (AR-03, ADR 0005 R32). Reads the known-user projection; no authorization
 * (the caller has authorized its own operation). A user who never signed in is unknown (AS-05).
 */
export abstract class UsersPublicApi {
  /** The user signed in at least once and their last token had the realm role `teacher` (new owner, #113). */
  abstract isTeacher(sub: string): Promise<boolean>;
  /** id → display name of known users among `ids` (authors in listings); unknown ids are left out. */
  abstract displayNames(ids: readonly string[]): Promise<ReadonlyMap<string, string>>;
  /** The display name of one user (the creator of new content), null when unknown. */
  async displayName(sub: string): Promise<string | null> {
    return (await this.displayNames([sub])).get(sub) ?? null;
  }
  /**
   * id → display name, login and `student` (the searchStudents population) of known users among `ids` (members of
   * a group, R61, CRS-015); a user who never signed in (or was erased) is left out.
   */
  abstract profiles(ids: readonly string[]): Promise<ReadonlyMap<string, UserProfile>>;
  /** The realm roles of one known user (their last token), null when unknown. */
  abstract rolesOf(id: string): Promise<readonly Role[] | null>;
  /** Personal-data erasure (#110): removes the user's record. The erasure operation (W7 placeholder) calls this. */
  abstract erase(sub: string): Promise<void>;
}

@Injectable()
export class UsersPublicApiImpl extends UsersPublicApi {
  constructor(private readonly users: UsersService) {
    super();
  }

  isTeacher(sub: string): Promise<boolean> {
    return this.users.isTeacher(sub);
  }

  displayNames(ids: readonly string[]): Promise<ReadonlyMap<string, string>> {
    return this.users.displayNames(ids);
  }

  profiles(ids: readonly string[]): Promise<ReadonlyMap<string, UserProfile>> {
    return this.users.profiles(ids);
  }

  rolesOf(id: string): Promise<readonly Role[] | null> {
    return this.users.rolesOf(id);
  }

  erase(sub: string): Promise<void> {
    return this.users.erase(sub);
  }
}
