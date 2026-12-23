import 'reflect-metadata';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { captureLogger, createTestIssuer, testConfig } from '@mish/service-kit/testing';
import { testDatabase } from '@mish/service-kit/testing/mongo';
import { ChaptersService } from '../../../src/modules/chapters/chapters.service';
import { afterNextRead, audited, deniedEntities, onCollection } from '../../shared/write-races';
import { client, COLLECTIONS, startHarness, type Harness, type Who } from '../courses/courses.fixture';

// Access grants, deletion and unpublishing of a chapter against a change of the owner (R105) or a deletion that lands
// between the guard's read and the write, or while the write's transaction is open.

let h: Harness;
let c: ReturnType<typeof client>;
const log = captureLogger();
/** Audit entries count from here: the start of the test, moved past the concurrent change. */
let mark = 0;

beforeAll(async () => {
  h = await startHarness(inject('mongoUrl'), log.logger, { testDatabase, createTestIssuer, testConfig });
  c = client(h);
});
afterAll(async () => {
  await h.app.close();
  await h.t.close();
});
beforeEach(async () => {
  for (const name of COLLECTIONS) await h.t.db.collection(name).deleteMany({});
  mark = log.raw().length;
});
afterEach(() => vi.restoreAllMocks());

const alice: Who = () => c.personas.alice();
const dana: Who = () => c.personas.dana();
const carol: Who = () => c.personas.carol();
const bart: Who = () => c.personas.bart();

interface Doc {
  _id: string;
  version: number;
  ownerId?: string;
  accessGrants: { id: string; target: { type: string; groupId?: string }; origin?: { type: string } }[];
}
const docs = (name: 'chapters' | 'courses_courses') => h.t.db.collection<Doc>(name);
const chapterDoc = (id: string) => docs('chapters').findOne({ _id: id });
const audit = () => audited(log.raw().slice(mark));
const denied = () => deniedEntities(log.raw().slice(mark));
/** `afterNextRead`, the audit counted from after the change. */
const changedAfterRead = (service: { get(id: string): Promise<unknown> }, change: () => Promise<unknown>) =>
  afterNextRead(service, async () => {
    await change();
    mark = log.raw().length;
  });

// ------------------------------------------------------------------------------------- chapter grants (#530, R105)

describe('access-grant.manage is decided again on the chapter the write’s transaction reads', () => {
  const setup = async () => {
    await c.signIn(alice, dana, bart);
    const id = await c.chapter(alice, 'A', 'all');
    return { id, version: (await chapterDoc(id))!.version, grantId: (await chapterDoc(id))!.accessGrants[0]!.id };
  };
  const toDana = async (id: string, version: number) =>
    expect((await c.call('put', `/api/chapters/${id}/owner`, carol, { version, ownerId: 'dana' })).status).toBe(200);
  const create = (id: string, target: Record<string, unknown> = { type: 'user', userId: 'bart' }, who = alice) =>
    c.call('post', `/api/chapters/${id}/access-grants`, who, { target });
  const remove = (id: string, grantId: string, who = alice) =>
    c.call('delete', `/api/chapters/${id}/access-grants/${grantId}`, who);
  const grantsOf = async (id: string) => (await chapterDoc(id))!.accessGrants.map((g) => g.id);

  it('the owner changes after the load → the previous owner’s new grant is 403, nothing written, audited denied', async () => {
    const { id, version, grantId } = await setup();
    changedAfterRead(h.app.get(ChaptersService), () => toDana(id, version));
    const res = await create(id);
    expect([res.status, res.body.code]).toEqual([403, 'NOT_PERMITTED']);
    expect(await grantsOf(id)).toEqual([grantId]);
    expect(audit()).toEqual(['create:denied']);
    expect(denied()).toEqual([['chapter', id, 'A']]);
  });

  it('the same for a group grant', async () => {
    const { id, version, grantId } = await setup();
    const groupId = await c.group(alice, ['bart']);
    changedAfterRead(h.app.get(ChaptersService), () => toDana(id, version));
    const res = await create(id, { type: 'group', groupId });
    expect([res.status, res.body.code]).toEqual([403, 'NOT_PERMITTED']);
    expect(await grantsOf(id)).toEqual([grantId]);
    expect(await h.t.db.collection('chapters_groups').countDocuments({})).toBe(0);
  });

  it('the owner changes after the load → the previous owner’s removal is 403, the grant stays, audited denied', async () => {
    const { id, version, grantId } = await setup();
    changedAfterRead(h.app.get(ChaptersService), () => toDana(id, version));
    const res = await remove(id, grantId);
    expect([res.status, res.body.code]).toEqual([403, 'NOT_PERMITTED']);
    expect(await grantsOf(id)).toEqual([grantId]);
    expect(audit()).toEqual(['delete:denied']);
    expect(denied()).toEqual([['chapter', id, 'A']]);
  });

  it.each(['create', 'remove'] as const)(
    'the owner change commits while the %s transaction is open → it is retried and 403, audited once',
    async (operation) => {
      const { id, version, grantId } = await setup();
      const write = onCollection(h.app.get(ChaptersService), 'updateOne', true);
      const writing = (operation === 'create' ? create(id) : remove(id, grantId)).then((r) => r);
      await write.reached;
      await toDana(id, version);
      mark = log.raw().length;
      write.release();
      const res = await writing;
      expect([res.status, res.body.code]).toEqual([403, 'NOT_PERMITTED']);
      expect(await grantsOf(id)).toEqual([grantId]);
      expect(audit()).toEqual([`${operation === 'create' ? 'create' : 'delete'}:denied`]);
      expect(denied()).toEqual([['chapter', id, 'A']]);
    },
  );

  it('the admin’s grant and removal pass through an owner change; a grant does not raise the version', async () => {
    const { id, version, grantId } = await setup();
    changedAfterRead(h.app.get(ChaptersService), () => toDana(id, version));
    expect((await create(id, undefined, carol)).status).toBe(201);
    expect((await remove(id, grantId, carol)).status).toBe(204);
    expect((await chapterDoc(id))!.version).toBe(version + 1); // the owner change only
  });

  it('the chapter is deleted after the load → grant and removal are 404, nothing audited', async () => {
    for (const operation of ['create', 'remove'] as const) {
      const { id, version, grantId } = await setup();
      changedAfterRead(h.app.get(ChaptersService), async () =>
        expect((await c.call('delete', `/api/chapters/${id}?version=${version}`, alice)).status).toBe(204),
      );
      const res = await (operation === 'create' ? create(id) : remove(id, grantId));
      expect(res.status, operation).toBe(404);
      expect(audit(), operation).toEqual([]);
    }
  });

  // The version a request carries can be newer than the chapter the guard decided on.
  it.each(['delete', 'unpublish'] as const)(
    'the owner changes after the load → %s over the new version is 409, the chapter stays published',
    async (operation) => {
      const { id, version } = await setup();
      changedAfterRead(h.app.get(ChaptersService), () => toDana(id, version));
      const res = await (operation === 'delete'
        ? c.call('delete', `/api/chapters/${id}?version=${version + 1}`, alice)
        : c.call('post', `/api/chapters/${id}/unpublish`, alice, { version: version + 1 }));
      expect([res.status, res.body.code, res.body.params]).toEqual([
        409,
        'VERSION_CONFLICT',
        { currentVersion: version + 1 },
      ]);
      expect(await chapterDoc(id)).toMatchObject({ state: 'published', ownerId: 'dana', version: version + 1 });
      expect(audit()).toEqual([]);
    },
  );
});
