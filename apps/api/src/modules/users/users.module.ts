import { Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { KnownUsersInterceptor } from './known-users.interceptor';
import { UsersPublicApi, UsersPublicApiImpl } from './public-api';
import { UsersUseSource, UsersUseSourceImpl } from './use-source';
import { UsersController } from './users.controller';
import { USERS_CLOCK, UsersService, type Clock } from './users.service';
import { VersionConflictInterceptor } from './version-conflict.interceptor';

/**
 * The `users` module (ADR 0005 R32, #113): known users written from authenticated requests (KnownUsersInterceptor,
 * app-wide), `listUsers` for the admin, and UsersPublicApi (owner checks, display names, erasure) for other modules.
 * It imports no other module, so `chapters` and `models` can depend on it.
 */
@Module({
  controllers: [UsersController],
  providers: [
    { provide: USERS_CLOCK, useValue: ((): Date => new Date()) satisfies Clock },
    UsersService,
    { provide: APP_INTERCEPTOR, useClass: KnownUsersInterceptor },
    { provide: APP_INTERCEPTOR, useClass: VersionConflictInterceptor },
    { provide: UsersPublicApi, useClass: UsersPublicApiImpl },
    { provide: UsersUseSource, useClass: UsersUseSourceImpl },
  ],
  exports: [UsersPublicApi, UsersUseSource],
})
export class UsersModule {}
