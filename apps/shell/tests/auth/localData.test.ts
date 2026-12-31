// @mish/ui keeps the local drafts and @mish/auth deletes them at sign-out, each with the database's name of its own:
// the shell has both, so it holds them together.
import { LOCAL_DATABASES } from '@mish/auth';
import { createIndexedDbStore } from '@mish/ui/local-draft';
import { describe, expect, it } from 'vitest';

describe('local data of the signed-in user (S9)', () => {
  it('S9: the database the local drafts are kept in is one the sign-out deletes', () => {
    const opened: string[] = [];
    // The open is never answered: the name is all that matters here.
    void createIndexedDbStore({
      open: (name: string) => {
        opened.push(name);
        return {};
      },
    } as unknown as IDBFactory).keys();

    expect(opened).toHaveLength(1);
    expect(LOCAL_DATABASES).toContain(opened[0]);
  });
});
