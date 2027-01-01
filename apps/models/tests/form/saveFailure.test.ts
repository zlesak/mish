// What a left form says about a save that failed (#584), from how far the save got.
import { describe, expect, it } from 'vitest';
import { ApiError } from '@mish/api-client';
import { leftNews, type Before, type Reached } from '../../src/form/saveFailure';

const reached: Reached = {
  publish: false,
  created: null,
  accepted: false,
  processing: undefined,
  saved: false,
  sent: true,
};
const before: Before = { dirtyForm: true, published: false };
const error = new TypeError('Failed to fetch');
const refusedPicture = new ApiError({ type: 'x', title: 'x', status: 400, code: 'PICTURE_FAILED' });

describe('leftNews', () => {
  it.each<[string, Partial<Reached>, Partial<Before>, string]>([
    ['a created model', { created: 'm1' }, {}, 'publish'],
    ['a stored edit whose publish failed', { publish: true, saved: true, accepted: true }, {}, 'publish'],
    ['a publish of an unchanged draft', { publish: true }, { dirtyForm: false }, 'publish'],
    ['a publish alone of a published model', { publish: true }, { dirtyForm: false, published: true }, 'nothing'],
    ['an accepted edit whose files failed', { accepted: true, processing: 'failed' }, {}, 'filesFailed'],
    ['an accepted edit whose files still run', { accepted: true, processing: 'running' }, {}, 'filesUnknown'],
    ['a create whose processing failed', { processing: 'failed' }, {}, 'notSaved'],
    ['a create still processed', { processing: 'running' }, {}, 'saveUnknown'],
    ['a write that was not accepted', {}, {}, 'error'],
  ])('%s', (_, how, form, news) => {
    expect(leftNews({ ...reached, ...how }, { ...before, ...form }, error)).toBe(news);
  });

  it('a picture that was all there was to save is not saved', () => {
    expect(leftNews(reached, before, refusedPicture)).toBe('notSaved');
  });
});
