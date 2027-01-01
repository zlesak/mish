import { describe, expect, it } from 'vitest';
import { TextureLoads } from '../../src/scene/TextureLoads';

const live = () => new AbortController().signal;

describe('TextureLoads', () => {
  it('a noted file is missing until it is queued; a loaded one is forgotten', () => {
    const loads = new TextureLoads();
    loads.note('m', 't', '/t');
    expect(loads.missing('m')).toEqual([{ textureId: 't', url: '/t' }]);
    const load = loads.start('m', 't', '/t', live());
    expect(loads.missing('m')).toEqual([]);
    expect(load.needed()).toBe(true);
    load.arrived();
    expect(load.needed()).toBe(false);
    expect(loads.missing('m')).toEqual([]);
  });

  it('a cancelled load is missing and stalled, and no longer running', () => {
    const loads = new TextureLoads();
    const cancel = new AbortController();
    loads.start('m', 't', '/t', cancel.signal);
    loads.start('m', '', '/main', live());
    expect(loads.running().map((load) => load.url)).toEqual(['/t', '/main']);
    cancel.abort();
    expect(loads.running().map((load) => load.url)).toEqual(['/main']);
    expect(loads.missing('m')).toEqual([{ textureId: 't', url: '/t' }]);
    expect(loads.stalled('m')).toEqual(new Map([['t', '/t']]));
  });

  it('a newer file ends the load of the old one; the same file asked again does not', () => {
    const loads = new TextureLoads();
    const first = loads.supersede('m', 't', '/old');
    expect(loads.supersede('m', 't', '/old')).toBe(first);
    const other = loads.supersede('m', 'u', '/u');
    const next = loads.supersede('m', 't', '/new');
    expect([first.aborted, other.aborted, next.aborted]).toEqual([true, false, false]);
  });

  it('a late answer of the old file leaves the load of the newer one', () => {
    const loads = new TextureLoads();
    const old = loads.start('m', 't', '/old', live());
    const next = loads.start('m', 't', '/new', live());
    old.arrived();
    expect(next.needed()).toBe(true);
    next.arrived();
    expect(next.needed()).toBe(false);
  });

  it('a load of the same file queued again is done by whichever answers first', () => {
    const loads = new TextureLoads();
    const first = loads.start('m', 't', '/t', live());
    const again = loads.start('m', 't', '/t', live());
    first.arrived();
    expect(again.needed()).toBe(false);
  });

  it('a failed load stays, stalled, until it is tried again and arrives', () => {
    const loads = new TextureLoads();
    loads.start('m', 't', '/t', live()).fail();
    expect(loads.stalled('m')).toEqual(new Map([['t', '/t']]));
    expect(loads.missing('m')).toEqual([]);
    const again = loads.start('m', 't', '/t', live());
    expect(loads.stalled('m')).toEqual(new Map());
    again.arrived();
    expect(again.needed()).toBe(false);
  });

  it('a texture removed in the middle of its load ends it, and one put back is a new load', () => {
    const loads = new TextureLoads();
    const signal = loads.supersede('m', 't', '/t');
    const old = loads.start('m', 't', '/t', signal);
    loads.end('m', 't');
    expect(signal.aborted).toBe(true);
    expect(old.needed()).toBe(false);
    const back = loads.start('m', 't', '/t', loads.supersede('m', 't', '/t'));
    old.arrived();
    old.fail();
    expect(loads.supersede('m', 't', '/t').aborted).toBe(false);
    expect(back.needed()).toBe(true);
  });

  it('a removed model is forgotten, others stay; a late answer for it changes nothing', () => {
    const loads = new TextureLoads();
    const old = loads.start('m', 't', '/t', live());
    loads.start('n', 't', '/t', live());
    loads.forget('m');
    old.fail();
    old.arrived();
    expect(loads.stalled('m')).toEqual(new Map());
    expect(loads.running().map((load) => load.modelId)).toEqual(['n']);
  });

  it('the main texture asked for last is the one waited for', async () => {
    const loads = new TextureLoads();
    const done = Promise.resolve();
    loads.askedMain('m', '/main', done);
    expect(loads.mainOf('m', '/main')).toBe(done);
    expect(loads.mainOf('m', '/other')).toBeUndefined();
    expect(loads.mainOf('n', '/main')).toBeUndefined();
  });

  it('a new scene has nothing missing and keeps the files; disposal drops both', () => {
    const loads = new TextureLoads();
    const first = loads.supersede('m', 't', '/t');
    loads.note('m', 't', '/t');
    loads.reset();
    expect(loads.missing('m')).toEqual([]);
    expect(loads.supersede('m', 't', '/t')).toBe(first);
    loads.clear();
    expect(loads.supersede('m', 't', '/t')).not.toBe(first);
  });
});
