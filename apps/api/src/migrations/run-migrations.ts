import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import path from 'node:path';
import type { Db, MongoClient, MongoClientOptions } from 'mongodb';

/**
 * Data and index migrations (ADR 0004 R7: migrate-mongo), run at every app start before the app listens (W11, #101).
 * Idempotent: the changelog records each applied file, so a restart or a redeploy of the same release applies
 * nothing; a rollback to an older image leaves newer migrations in place (they must stay backward compatible, runbook
 * docs/runbooks/deploy.md). A failing migration rejects, which stops the start: the deploy's health wait fails and the
 * previous release keeps serving.
 */

/** apps/api/migrations: plain CommonJS files, copied into the image as they are (no build step). */
export const MIGRATIONS_DIR = path.resolve(__dirname, '../../migrations');
export const CHANGELOG_COLLECTION = 'platform_migrations';
/**
 * Held only while pending migrations run, as a lease (DEVCR-V4 M2): the holder renews `expiresAt` every quarter of
 * LEASE_MS; a start that finds a live lock waits (bounded), one that finds an expired lease (the holder died: OOM,
 * reboot, SIGKILL mid-index-build) takes it over. A start with nothing pending never touches it, so a lock left behind
 * can never keep the previous release from starting. Manual release: docs/runbooks/deploy.md ("Zámek migrací").
 */
export const LOCK_COLLECTION = 'platform_migrations_lock';
const LOCK_ID = 'migrations';
const DEFAULT_LEASE_MS = 60_000;
const DEFAULT_LOCK_WAIT_MS = 120_000;

export interface RunMigrationsOptions {
  /** MONGO_URL, the database name included. */
  readonly url: string;
  readonly migrationsDir?: string;
  readonly timeoutMs?: number;
  /** How long a start waits for another start's live lock before it gives up (and the container restarts). */
  readonly lockWaitMs?: number;
  readonly leaseMs?: number;
  readonly pollMs?: number;
  /** Who holds the lock, as shown to a waiting start and in the error (default host:pid:random). */
  readonly owner?: string;
  /** Lock events worth a log line (takeover of an expired lease, waiting). */
  readonly log?: (message: string, fields: Record<string, unknown>) => void;
}

interface MigrateMongo {
  config: { set(config: unknown): void };
  database: { connect(): Promise<{ client: MongoClient; db: Db }> };
  status(db: Db): Promise<{ fileName: string; appliedAt: string | Date }[]>;
  up(db: Db, client: MongoClient): Promise<string[]>;
}

interface LockDoc {
  _id: string;
  owner?: string;
  createdAt?: Date;
  expiresAt?: Date;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function acquireLock(
  db: Db,
  {
    owner,
    leaseMs,
    lockWaitMs,
    pollMs,
    log,
  }: { owner: string; leaseMs: number; lockWaitMs: number; pollMs: number; log?: RunMigrationsOptions['log'] },
): Promise<void> {
  const lock = db.collection<LockDoc>(LOCK_COLLECTION);
  // Round-1 code (W11) created a TTL index on createdAt (300 s); it would delete a lease that is still being renewed.
  // Idempotent: only TTL indexes that exist are dropped, and a collection that does not exist yet lists none.
  for (const index of await lock.indexes().catch(() => [])) {
    if (index.expireAfterSeconds !== undefined && index.name) await lock.dropIndex(index.name);
  }
  const deadline = Date.now() + lockWaitMs;
  let waiting = false;
  for (;;) {
    const now = new Date();
    const lease = { owner, createdAt: now, expiresAt: new Date(now.getTime() + leaseMs) };
    try {
      await lock.insertOne({ _id: LOCK_ID, ...lease });
      return;
    } catch (error) {
      if ((error as { code?: number }).code !== 11000) throw error;
    }
    // Held. An expired lease (or one without a lease, from an older release) is taken over in one conditional write.
    const takeover = await lock.findOneAndUpdate(
      { _id: LOCK_ID, $or: [{ expiresAt: { $lt: now } }, { expiresAt: { $exists: false } }] },
      { $set: lease },
    );
    if (takeover) {
      log?.('migrations: took over an expired lock', {
        previousOwner: takeover.owner ?? null,
        since: takeover.createdAt,
      });
      return;
    }
    const held = await lock.findOne({ _id: LOCK_ID });
    if (Date.now() >= deadline) {
      throw new Error(
        `could not migrate: lock held by ${held?.owner ?? '?'} since ${held?.createdAt?.toISOString() ?? '?'} ` +
          `(lease until ${held?.expiresAt?.toISOString() ?? '?'}); waited ${Math.round(lockWaitMs / 1000)} s. ` +
          `If no other app is migrating, release it: docs/runbooks/deploy.md, "Zámek migrací".`,
      );
    }
    if (!waiting) {
      waiting = true;
      log?.('migrations: waiting for the lock', { holder: held?.owner ?? null, until: held?.expiresAt ?? null });
    }
    await sleep(pollMs);
  }
}

/** Applies pending migrations; returns the file names applied by this run (empty when nothing was pending). */
export async function runMigrations({
  url,
  migrationsDir = MIGRATIONS_DIR,
  timeoutMs = 10_000,
  lockWaitMs = DEFAULT_LOCK_WAIT_MS,
  leaseMs = DEFAULT_LEASE_MS,
  pollMs = 1_000,
  owner = `${hostname()}:${process.pid}:${randomUUID().slice(0, 8)}`,
  log,
}: RunMigrationsOptions): Promise<string[]> {
  // migrate-mongo is ESM-only; Node 24 loads it from this CommonJS build with import().
  const migrate = (await import('migrate-mongo')) as unknown as MigrateMongo;
  const options: MongoClientOptions = { serverSelectionTimeoutMS: timeoutMs };
  // config.set is process-global in migrate-mongo; the app runs migrations once, before anything else uses it.
  migrate.config.set({
    mongodb: { url, options },
    migrationsDir,
    changelogCollectionName: CHANGELOG_COLLECTION,
    // migrate-mongo's own lock is off: it checks and inserts in two steps (not atomic) and creates its TTL index
    // without awaiting it, which rejected after the client closed (unhandled rejection = the app exits).
    lockTtl: 0,
    migrationFileExtension: '.cjs',
    useFileHash: false,
    moduleSystem: 'commonjs',
  });
  const { client, db } = await migrate.database.connect();
  try {
    const pending = (await migrate.status(db)).filter((item) => item.appliedAt === 'PENDING');
    if (pending.length === 0) return [];
    await acquireLock(db, { owner, leaseMs, lockWaitMs, pollMs, ...(log ? { log } : {}) });
    const lock = db.collection<LockDoc>(LOCK_COLLECTION);
    const renew = setInterval(
      () => {
        void lock
          .updateOne({ _id: LOCK_ID, owner }, { $set: { expiresAt: new Date(Date.now() + leaseMs) } })
          // eslint-disable-next-line mish/no-dropped-rejection -- the next beat renews the lease
          .catch(() => undefined);
      },
      Math.max(50, Math.floor(leaseMs / 4)),
    );
    try {
      // up() reads the changelog again: a start that waited for the lock finds what the other one applied.
      return await migrate.up(db, client);
    } finally {
      clearInterval(renew);
      await lock.deleteOne({ _id: LOCK_ID, owner });
    }
  } finally {
    await client.close();
  }
}
