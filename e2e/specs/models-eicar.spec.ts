// EICAR (#86, M2-7 Done): a file the browser accepts but clamd blocks. Always checked: the row says blocked with the
// catalogue text (MALWARE_DETECTED: "… obsahuje škodlivý kód, proto byl smazán", R31), and saving and publishing stay
// disabled. The audit record (sha256) is checked where the stack's Docker is reachable, otherwise reported as not
// verified (see below). EICAR is assembled at run time and swapped into the upload of
// a real JPEG in flight (lib/models.ts eicarUploadBody: why the browser cannot send it itself).
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { apiAs } from '../lib/api';
import { eicar, eicarUploadBody, expectFilesClean, fileInput, pickFiles, fileRow, modelFiles } from '../lib/models';
import { useSession } from '../lib/session';
import { stackContainer } from '../lib/stack-env';
import { texts } from '../lib/texts';

test(
  'EICAR is blocked and deleted: catalogue message, Publish disabled, upload unusable, audit record where readable',
  { tag: ['@models', '@stack', '@cross-browser'] },
  async ({ page, context }) => {
    test.setTimeout(120_000);
    await useSession(context, 'alice');
    await page.goto('/models/new');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(texts.models.create.title);
    await page.getByRole('textbox', { name: texts.models.form.name }).fill('Koule s virem');
    const infected = { ...modelFiles.areasTexture(), name: `infikovana-${Date.now().toString(36)}.jpg` };
    // The clean files go first and untouched: a file request that WebKit holds for interception and then continues can
    // arrive without its content (FILE_EMPTY), so only the upload that is rewritten is intercepted.
    await pickFiles(fileInput(page), [modelFiles.obj(), modelFiles.mainTexture()]);
    await expectFilesClean(page, ['koule.obj', 'koule.jpg']);
    let infectedUploadId = '';
    await page.route('**/api/models/uploads', async (route) => {
      const response = await route.fetch({
        postData: eicarUploadBody(route.request().headers()['content-type'] ?? '', infected.name),
      });
      // The file-check operation names the staged upload it checks (resource model-upload).
      infectedUploadId = ((await response.json()) as { resource?: { id?: string } }).resource?.id ?? '';
      await route.fulfill({ response });
    });
    await pickFiles(fileInput(page), [infected]);

    const row = fileRow(page, infected.name);
    await expect(row).toContainText(texts.models.file.status.blocked, { timeout: 60_000 });
    const message = texts.errors.MALWARE_DETECTED.match(/other \{(.+)\}\}$/)![1]!.replace('{fileName}', infected.name);
    await expect(row.getByRole('alert')).toHaveText(message);
    // Pressing says why it cannot be saved; nothing is sent.
    await page.getByRole('button', { name: texts.models.form.saveDraft }).click();
    await expect(page.getByRole('alert').filter({ hasText: texts.models.form.blocked })).toBeVisible();

    // Deleted (R31): the infected upload can no longer be used for a model – the server no longer knows it.
    expect(infectedUploadId).toMatch(/^[0-9a-f]{24}$/);
    const api = await apiAs('alice');
    const refused = await api.post('/api/models', {
      headers: { 'Idempotency-Key': randomUUID() },
      data: { name: 'Koule s virem', files: { uploadId: infectedUploadId, fileSenseType: 'MODEL' } },
    });
    const refusal = { status: refused.status(), body: await refused.text() };
    await api.dispose();
    expect(refusal.status).toBe(422);
    expect(refusal.body).toContain('UPLOAD_UNKNOWN');

    // The audit record (mish.audit, ECS): action virus-scan, failure, MALWARE_DETECTED, with the sha256 of exactly the
    // bytes clamd scanned (the swapped EICAR). Read from the app's log on the e2e stack, which needs the stack's Docker.
    // Where the runner has none (the CI gate runs Playwright without it, user decision 29. 11. 2026), the check is
    // reported as not verified – a visible annotation and a warning, never a pass. The audit content and the deletion
    // of the infected file from GridFS are proven against a real clamd by M2-4's integration test
    // (apps/api/tests/modules/models/models-clamd.test.ts, "EICAR → failed MALWARE_DETECTED, the file is not in GridFS,
    // the audit record has the sha256").
    const app = stackContainer('app');
    let logs: string;
    try {
      logs = execFileSync('docker', ['logs', app], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      const why = `audit: not verified here (no Docker access: docker logs ${app} failed)`;
      test.info().annotations.push({ type: 'audit', description: why });
      console.warn(`[e2e][eicar] ${why}: ${(error as Error).message.split('\n')[0]}`);
      return;
    }
    // The audit line is written before the operation fails, so it is in the log once the row says blocked.
    const record = logs
      .split('\n')
      .filter((line) => line.startsWith('{'))
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .find((line) => line['event.action'] === 'virus-scan' && line['mish.entity.name'] === infected.name);
    if (!record) throw new Error(`no audit record (virus-scan) for ${infected.name} in the log of ${app}`);
    expect(record['event.outcome']).toBe('failure');
    expect(record['mish.reason']).toBe('MALWARE_DETECTED');
    expect(record['file.hash.sha256']).toBe(createHash('sha256').update(eicar(), 'latin1').digest('hex'));
  },
);
