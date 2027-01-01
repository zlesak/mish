// @vitest-environment jsdom
// The steps of one save (modelWrite.ts) against a page that only records what it is told.
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { followOperation } from '@mish/api-client';
import type { Model } from '@mish/api-client/models';
import { writeModel, type Press } from '../../src/form/modelWrite';
import type { SavePage } from '../../src/form/savePage';
import { fakeAuth, tokensFor } from '../auth';
import { json } from '../fakeApi';

vi.mock('@mish/api-client', async (original) => ({
  ...(await original<typeof import('@mish/api-client')>()),
  followOperation: vi.fn(),
}));

const stored = {
  id: 'm9',
  name: 'Koule',
  state: 'draft',
  processingState: 'ready',
  version: 1,
  model: { id: 'f1', name: 'koule.obj', senseType: 'MODEL', relatedFiles: [] },
} as Model;

let requests: string[];
let put: () => Response;
const operation = (state: string) => ({ id: 'p', kind: 'model-processing', state, created: 'x' });

beforeAll(async () => {
  await fakeAuth(tokensFor('alice-sub', ['teacher'], 'Alice')).restore();
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const line = `${init?.method ?? 'GET'} ${new URL(String(input), 'https://app').pathname}`;
    requests.push(line);
    if (line === 'PUT /api/models/m9') return put();
    return json(stored);
  });
});
beforeEach(() => {
  requests = [];
  put = () => json(operation('succeeded'), 202);
});

function page(): SavePage {
  return {
    isOpen: () => true,
    dropCopies: vi.fn(),
    dispatch: vi.fn(),
    setModel: vi.fn(),
    filesOver: () => ({ uploadId: 'u-new', name: 'nova.obj', fileSenseType: 'MODEL', relatedFiles: [] }),
    storedFiles: async (held) => held.model,
    goOnFrom: vi.fn(),
    typed: () => false,
    stay: vi.fn(),
    finish: vi.fn(),
    changed: vi.fn(),
    takeOver: vi.fn(),
    sendFilesAgain: vi.fn(),
    readPublishTarget: vi.fn(),
    fileGone: async () => false,
    toasts: { toastLeft: vi.fn(), warnNotSaved: vi.fn(), warnPublishLeft: vi.fn(), successToast: vi.fn() },
    sayNotSaved: vi.fn(),
    warnPicture: vi.fn(),
    leftTexts: { filesFailed: 'a', filesUnknown: 'b', notSaved: 'c', saveUnknown: 'd' },
    savedEarlier: vi.fn(),
  };
}

/** A press over the stored model; `newFiles` = the save replaces its files. */
function press(over: Partial<Press> & { newFiles?: boolean; noPicture?: boolean } = {}): Press {
  const { newFiles = false, noPicture = false, ...rest } = over;
  return {
    model: stored,
    details: { name: 'Koule II', studentDescription: null, orientation: null },
    built: newFiles
      ? ({ uploadId: 'u-new', name: 'nova.obj', fileSenseType: 'MODEL', relatedFiles: [] } as never)
      : null,
    entries: [],
    filesChanged: newFiles,
    dirtyFields: true,
    dirtyForm: true,
    filesUnknown: false,
    unanswered: null,
    picture: {
      needed: noPicture,
      dirty: noPicture,
      forSave: async () => ({ failed: true }),
      drawFrom: async () => ({}),
      forget: () => undefined,
    },
    ...rest,
  };
}

const memory = () => ({
  createRef: { current: undefined },
  lostRef: { current: undefined },
  unsettledRef: { current: [] },
});
const save = (what: Press, on: SavePage, publish = false) =>
  writeModel(what, { publish, areaMapping: [] }, memory(), on);
const onlyPicture = { noPicture: true, dirtyFields: false };

describe('writeModel', () => {
  it('a picture that was all there was to save on a published model: said, and nothing is sent', async () => {
    const on = page();
    await save(press({ ...onlyPicture, model: { ...stored, state: 'published' } }), on, true);
    expect(requests).toEqual([]);
    expect(on.sayNotSaved).toHaveBeenCalledWith(expect.objectContaining({ code: 'PICTURE_FAILED' }));
  });

  it('publishing a draft goes on without that picture', async () => {
    const on = page();
    await save(press(onlyPicture), on, true);
    expect(requests).toEqual(['POST /api/models/m9/publish']);
  });

  it('new files without an answer that are not stored: they are not known', async () => {
    put = () => {
      throw new TypeError('Failed to fetch');
    };
    const on = page();
    await save(press({ newFiles: true }), on);
    expect(on.dispatch).toHaveBeenCalledWith({ type: 'filesUnknown', unknown: true });
  });

  it.each([
    ['failed', 0],
    ['running', 1],
  ])('an edit whose processing is %s says the missing picture %i times', async (state, times) => {
    put = () => json(operation(state), 202);
    vi.mocked(followOperation).mockResolvedValue({ reason: 'superseded', operation: undefined } as never);
    const on = page();
    await save(press({ picture: { ...press().picture, needed: true } }), on);
    expect(on.warnPicture).toHaveBeenCalledTimes(times);
  });
});
