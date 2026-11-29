// Many files at once (DEVCR-M2-7 MAJOR 1, R30): one OBJ and seven textures dropped together in one tab. The server
// follows at most 5 operation streams per user; the form follows a few file checks over SSE and polls the rest, so
// every row ends "bez virů" and none is reported interrupted.
import { expect, test } from '@playwright/test';
import { expectFilesClean, fileInput, modelFiles } from '../lib/models';
import { useSession } from '../lib/session';
import { texts } from '../lib/texts';

test(
  '1 OBJ + 7 JPG dropped at once in one tab: every file ends clean, none interrupted',
  { tag: ['@models', '@stack'] },
  async ({ page, context }) => {
    test.setTimeout(150_000);
    await useSession(context, 'alice');
    await page.goto('/models/novy');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(texts.models.create.title);
    const textures = Array.from({ length: 7 }, (_, i) => ({
      ...modelFiles.mainTexture(),
      name: `textura-${i + 1}.jpg`,
    }));
    const files = [modelFiles.obj(), ...textures];
    await fileInput(page).setInputFiles(files);
    await expectFilesClean(
      page,
      files.map((f) => f.name),
    );
    await expect(page.getByText(texts.models.file.status.interrupted)).toHaveCount(0);
  },
);
