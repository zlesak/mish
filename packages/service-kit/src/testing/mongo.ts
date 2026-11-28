// Integration-test Mongo (@mish/service-kit/testing/mongo): a single-node replica set in Testcontainers, because the
// outbox, the queue and the operations need multi-document transactions, which a standalone mongod refuses (ADR 0001).
// Same image as infra/compose.yaml. MISH_TEST_MONGO_URL points the tests at an existing replica set instead.
import { randomUUID } from 'node:crypto';
import { MongoDBContainer } from '@testcontainers/mongodb';
import { MongoClient, type Db } from 'mongodb';

export const MONGO_IMAGE = 'mongo:8.0.38';

export interface MongoReplicaSet {
  readonly url: string;
  stop(): Promise<void>;
}

export async function startMongoReplicaSet(): Promise<MongoReplicaSet> {
  const external = process.env['MISH_TEST_MONGO_URL'];
  if (external !== undefined && external !== '') return { url: external, stop: async () => undefined };
  const container = await new MongoDBContainer(MONGO_IMAGE).start();
  const url = `${container.getConnectionString()}?directConnection=true`;
  return { url, stop: async () => void (await container.stop()) };
}

/**
 * Vitest globalSetup: one replica set for the whole run, its URL provided as `mongoUrl` (read it with
 * `inject('mongoUrl')`). Each test file takes its own database via `testDatabase`.
 */
export async function mongoGlobalSetup({ provide }: { provide: (key: 'mongoUrl', value: string) => void }) {
  const rs = await startMongoReplicaSet();
  provide('mongoUrl', rs.url);
  return () => rs.stop();
}

export interface TestDatabase {
  readonly client: MongoClient;
  readonly db: Db;
  readonly url: string;
  close(): Promise<void>;
}

/** A fresh database on the shared replica set (dropped on close), so test files do not see each other's documents. */
export async function testDatabase(
  url: string,
  options: { readonly maxPoolSize?: number } = {},
): Promise<TestDatabase> {
  const name = `t_${randomUUID().replaceAll('-', '').slice(0, 16)}`;
  const client = new MongoClient(url, { maxPoolSize: options.maxPoolSize ?? 20 });
  await client.connect();
  const db = client.db(name);
  const dbUrl = withDatabase(url, name);
  return {
    client,
    db,
    url: dbUrl,
    close: async () => {
      await db.dropDatabase().catch(() => undefined);
      await client.close();
    },
  };
}

/** The same connection string pointing at another database (MONGO_URL carries the database name). */
export function withDatabase(url: string, name: string): string {
  const u = new URL(url);
  u.pathname = `/${name}`;
  return u.toString();
}

/** So a vitest config can name this module directly as its globalSetup (apps/api). */
export default mongoGlobalSetup;
