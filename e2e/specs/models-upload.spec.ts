// Many files at once (DEVCR-M2-7 MAJOR 1, R30): one OBJ and seven textures dropped together in one tab. The server
// follows at most 5 operation streams per user; the form follows a few file checks over SSE and polls the rest, so
// every row ends "bez virů" and none is reported interrupted.
import { expect, test, type Page } from '@playwright/test';
import { allModelFiles, expectFilesClean, fileInput, pickFiles, modelFiles } from '../lib/models';
import { useSession } from '../lib/session';
import { texts } from '../lib/texts';

/** The findings of the form are listed only when asked (CH-059); this one has at least the note about orientation. */
const openCheck = (page: Page) => page.getByRole('button', { name: texts.models.check.list, exact: true }).click();

test(
  '1 OBJ + 7 JPG dropped at once in one tab: every file ends clean, none interrupted',
  { tag: ['@models', '@stack'] },
  async ({ page, context }) => {
    test.setTimeout(150_000);
    await useSession(context, 'alice');
    await page.goto('/models/new');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(texts.models.create.title);
    const textures = Array.from({ length: 7 }, (_, i) => ({
      ...modelFiles.mainTexture(),
      name: `textura-${i + 1}.jpg`,
    }));
    const files = [modelFiles.obj(), ...textures];
    await pickFiles(fileInput(page), files);
    await expectFilesClean(
      page,
      files.map((f) => f.name),
    );
    await expect(page.getByText(texts.models.file.status.interrupted)).toHaveCount(0);
  },
);

test(
  'the colour check of areas (#43) in the real browser: a matching CSV gives no warning, a wrong colour one',
  { tag: ['@models', '@stack'] },
  async ({ page, context }) => {
    test.setTimeout(120_000);
    await useSession(context, 'alice');
    await page.goto('/models/new');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(texts.models.create.title);
    // The texture is decoded in a worker of the release build (createImageBitmap, OffscreenCanvas): the fixture's
    // three stripes are exactly the CSV's three colours, so nothing is reported, even with JPG edges on 128 px.
    await pickFiles(fileInput(page), allModelFiles());
    await expectFilesClean(
      page,
      allModelFiles().map((f) => f.name),
    );
    const colourWarning = page.getByText(/v textuře koule-oblasti není|v CSV nemá název|po kompresi JPG nerozliší/);
    await expect(page.getByText(texts.models.check.title)).toBeVisible();
    await openCheck(page);
    await expect(colourWarning).toHaveCount(0);

    // The same texture with a CSV that names a colour the texture does not have (a fresh tab: the first form has
    // unsaved files and would ask before leaving).
    const second = await context.newPage();
    await second.goto('/models/new');
    const csv = modelFiles.areasCsv();
    csv.buffer = Buffer.concat([csv.buffer, Buffer.from('#ff00ff;Navíc\n')]);
    await pickFiles(fileInput(second), [modelFiles.obj(), modelFiles.mainTexture(), modelFiles.areasTexture(), csv]);
    await openCheck(second);
    await expect(second.getByText(/#ff00ff \(Navíc\) v textuře koule-oblasti není/).first()).toBeVisible({
      timeout: 30_000,
    });
    await expect(second.getByText(/#ff0000 \(Severní pól\) v textuře/)).toHaveCount(0);

    // A colour of two areas keeps the CSV out: the finding names both (MOD-043).
    const third = await context.newPage();
    await third.goto('/models/new');
    const twice = modelFiles.areasCsv();
    twice.buffer = Buffer.concat([twice.buffer, Buffer.from('#FF0000;Navíc\n')]);
    await pickFiles(fileInput(third), [modelFiles.obj(), modelFiles.mainTexture(), modelFiles.areasTexture(), twice]);
    await openCheck(third);
    await expect(third.getByText(/barvu #ff0000 má víc oblastí: Severní pól; Navíc/).first()).toBeVisible({
      timeout: 30_000,
    });
  },
);
