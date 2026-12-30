/**
 * 2026-10-20 offline-first browser E2E (static export, signed-out).
 *
 * Flow: clean context -> create + save -> edit + save -> reload -> real
 * filled-form PDF export -> real report PDF export -> backup download ->
 * restore into a second clean context -> re-restore (skip) into the first.
 *
 * Synthetic data only. Every non-loopback HTTP request is aborted and every
 * WebSocket is intercepted (never connected). Recorded URLs drop query
 * strings so no key material is printed. No session, no auth bypass.
 */
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { PDFDocument, PDFName, PDFRawStream } from 'pdf-lib';
import { startStaticServer, type StaticServer } from './2026-10-20_static-server';
import { importSyntheticTraqForm } from './2026-12-28_synthetic-traq-form';

const STATIC_DIR = process.env.TRAQ_E2E_STATIC_DIR ?? 'out';

const SYNTHETIC = {
  client: 'E2E Synthetic Client',
  location: 'E2E Synthetic Location 0',
  date: '2026-01-15',
  treeNo: 'E2E-1',
  editedTreeNo: 'E2E-2',
} as const;

// Synthetic 1x1 PNG embedded inline for tests; not a user image.
const SYNTHETIC_PHOTO = {
  name: 'e2e-synthetic-pixel.png',
  mimeType: 'image/png',
  base64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
} as const;
const SYNTHETIC_PHOTO_BYTES = Buffer.from(SYNTHETIC_PHOTO.base64, 'base64');
const SYNTHETIC_PHOTO_FIELDS = {
  filename: SYNTHETIC_PHOTO.name,
  mimeType: SYNTHETIC_PHOTO.mimeType,
  type: 'photo',
  caption: '',
} as const;

interface StoredAssessment {
  id: string;
  header: { client: string; treeNo: string; addressTreeLocation: string };
}

interface GuardedContext {
  context: BrowserContext;
  page: Page;
  blocked: string[];
  dialogs: string[];
  nextSegmentFailures: string[];
}

let server: StaticServer | undefined;

function baseURL(): string {
  if (!server) throw new Error('Static server not started');
  return server.baseURL;
}

function redact(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.protocol}//${parsed.host}${parsed.pathname}`;
  } catch {
    return '[unparseable url]';
  }
}

async function newGuardedContext(browser: Browser): Promise<GuardedContext> {
  const origin = new URL(baseURL()).origin;
  const context = await browser.newContext({
    baseURL: baseURL(),
    viewport: { width: 412, height: 915 },
    isMobile: true,
    hasTouch: true,
    acceptDownloads: true,
    serviceWorkers: 'block',
  });
  const blocked: string[] = [];

  await context.route('**/*', async (route) => {
    const url = route.request().url();
    if (url === origin || url.startsWith(`${origin}/`)) {
      await route.continue();
      return;
    }
    blocked.push(redact(url));
    await route.abort('blockedbyclient');
  });

  await context.routeWebSocket(/.*/, async (ws) => {
    blocked.push(redact(ws.url()));
    await ws.close();
  });

  const page = await context.newPage();
  const nextSegmentFailures: string[] = [];
  const isNextSegment = (url: string) => /(^|[/])__next[^/]*[.]txt$/.test(new URL(url).pathname);
  page.on('requestfailed', (request) => {
    const reason = request.failure()?.errorText ?? 'unknown failure';
    // Navigation intentionally cancels in-flight prefetches; those are not missing assets.
    if (isNextSegment(request.url()) && reason !== 'net::ERR_ABORTED') {
      nextSegmentFailures.push(`${reason} ${redact(request.url())}`);
    }
  });
  page.on('response', (response) => {
    if (response.status() >= 400 && isNextSegment(response.url())) {
      nextSegmentFailures.push(`${response.status()} ${redact(response.url())}`);
    }
  });
  const dialogs: string[] = [];
  page.on('dialog', (dialog) => {
    dialogs.push(dialog.message());
    void dialog.dismiss();
  });

  return { context, page, blocked, dialogs, nextSegmentFailures };
}

/** Read Dexie's TRAQDatabase.assessments store directly (real IndexedDB). */
async function readAssessments(page: Page): Promise<StoredAssessment[]> {
  return page.evaluate(
    () =>
      new Promise<StoredAssessment[]>((resolve, reject) => {
        const request = indexedDB.open('TRAQDatabase');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const database = request.result;
          if (!database.objectStoreNames.contains('assessments')) {
            database.close();
            resolve([]);
            return;
          }
          const all = database.transaction('assessments', 'readonly').objectStore('assessments').getAll();
          all.onerror = () => reject(all.error);
          all.onsuccess = () => {
            database.close();
            resolve(all.result as StoredAssessment[]);
          };
        };
      })
  );
}

async function captureDownload(page: Page, trigger: () => Promise<void>, outDir: string) {
  const downloadPromise = page.waitForEvent('download', { timeout: 90_000 });
  await trigger();
  const download = await downloadPromise;
  expect(await download.failure()).toBeNull();
  const filePath = path.join(outDir, path.basename(download.suggestedFilename()));
  await download.saveAs(filePath);
  return { filename: download.suggestedFilename(), filePath, bytes: await readFile(filePath) };
}

async function openExport(page: Page, item: 'Fill TRAQ Form' | 'Generate Report'): Promise<void> {
  await page.getByRole('button', { name: 'Export assessment options' }).click();
  await page.getByRole('menuitem', { name: item }).click();
}

async function clickSave(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Save', exact: true }).click();
}

function field(page: Page, id: string) {
  return page.locator(`[id='${id}']`);
}

interface StoredMedia {
  id: string;
  assessmentId: string;
  filename: string;
  mimeType: string;
  type: string;
  caption: string;
  bytes: number[];
}

/** Read Dexie's media store, including the stored Blob bytes (real IndexedDB). */
async function readMedia(page: Page): Promise<StoredMedia[]> {
  return page.evaluate(async () => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('TRAQDatabase');
      request.onerror = () => reject(request.error);
      request.onsuccess = () => resolve(request.result);
    });
    try {
      if (!database.objectStoreNames.contains('media')) return [];
      const rows = await new Promise<Array<Record<string, unknown>>>((resolve, reject) => {
        const all = database.transaction('media', 'readonly').objectStore('media').getAll();
        all.onerror = () => reject(all.error);
        all.onsuccess = () => resolve(all.result as Array<Record<string, unknown>>);
      });
      return Promise.all(
        rows.map(async (row) => ({
          id: String(row.id),
          assessmentId: String(row.assessmentId),
          filename: String(row.filename),
          mimeType: String(row.mimeType),
          type: String(row.type),
          caption: String(row.caption),
          bytes: Array.from(new Uint8Array(await (row.blob as Blob).arrayBuffer())),
        }))
      );
    } finally {
      database.close();
    }
  });
}

function countImageXObjects(pdf: PDFDocument): number {
  let count = 0;
  for (const [, object] of pdf.context.enumerateIndirectObjects()) {
    if (object instanceof PDFRawStream && object.dict.get(PDFName.of('Subtype')) === PDFName.of('Image')) count += 1;
  }
  return count;
}

async function openMediaSection(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Mitigation & Summary' }).first().click();
  await expect(page.getByText('Media Attachments')).toBeVisible();
}

async function attachSyntheticPhoto(page: Page): Promise<void> {
  const chooserPromise = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: /^(Upload|Add file)$/ }).click();
  const chooser = await chooserPromise;
  await chooser.setFiles({
    name: SYNTHETIC_PHOTO.name,
    mimeType: SYNTHETIC_PHOTO.mimeType,
    buffer: SYNTHETIC_PHOTO_BYTES,
  });
}

async function expectThumbnail(page: Page): Promise<void> {
  const thumbnail = page.getByRole('img', { name: SYNTHETIC_PHOTO.name });
  // addMedia may wait up to 5 s for geolocation before writing.
  await expect(thumbnail).toBeVisible({ timeout: 15_000 });
  await expect.poll(() => thumbnail.evaluate((img) => (img as HTMLImageElement).naturalWidth)).toBe(1);
}

test.beforeAll(async () => {
  server = await startStaticServer(STATIC_DIR);
});

test.afterAll(async () => {
  await server?.close();
  server = undefined;
});

test('offline-first: create, edit, reload, export both PDFs, back up and restore', async ({ browser }, testInfo) => {
  const outDir = testInfo.outputPath('downloads');
  await mkdir(outDir, { recursive: true });

  const first = await newGuardedContext(browser);
  let second: GuardedContext | undefined;
  const { page } = first;
  let assessmentId = '';
  let backupPath = '';
  let reportImagesBefore = -1;

  try {
    await test.step('clean context starts with no assessments', async () => {
      await page.goto('/');
      await expect(page.getByText('No assessments yet')).toBeVisible();
      expect(await readAssessments(page)).toHaveLength(0);
    });

    await test.step('import a synthetic fillable TRAQ form (the ISA form is not bundled)', async () => {
      await importSyntheticTraqForm(page);
      await page.goto('/');
    });

    await test.step('create and save a synthetic assessment', async () => {
      await page.getByRole('link', { name: 'New Assessment' }).first().click();
      await expect(page).toHaveURL((url) => url.pathname.replace(/[/]$/, '') === '/assessment/new');
      await field(page, 'header.client').fill(SYNTHETIC.client);
      await field(page, 'header.date').fill(SYNTHETIC.date);
      await field(page, 'header.addressTreeLocation').fill(SYNTHETIC.location);
      await field(page, 'header.treeNo').fill(SYNTHETIC.treeNo);
      await clickSave(page);

      await expect
        .poll(async () => (await readAssessments(page)).map((record) => record.header.client))
        .toEqual([SYNTHETIC.client]);
      assessmentId = (await readAssessments(page))[0].id;
      expect(assessmentId).not.toBe('');
    });

    await test.step('edit, save, reload and see persisted values', async () => {
      await page.goto('/');
      await page.getByText(SYNTHETIC.location).click();
      await expect(page).toHaveURL((url) => url.searchParams.get('id') === assessmentId);

      await expect(field(page, 'header.treeNo')).toHaveValue(SYNTHETIC.treeNo);
      await field(page, 'header.treeNo').fill(SYNTHETIC.editedTreeNo);
      await clickSave(page);
      await expect
        .poll(async () => (await readAssessments(page)).find((record) => record.id === assessmentId)?.header.treeNo)
        .toBe(SYNTHETIC.editedTreeNo);

      await page.reload();
      await expect(field(page, 'header.treeNo')).toHaveValue(SYNTHETIC.editedTreeNo);
      await expect(field(page, 'header.client')).toHaveValue(SYNTHETIC.client);
      await expect(field(page, 'header.addressTreeLocation')).toHaveValue(SYNTHETIC.location);
    });

    await test.step('export the filled TRAQ form PDF (real pdf-lib output)', async () => {
      const { filename, bytes } = await captureDownload(page, () => openExport(page, 'Fill TRAQ Form'), outDir);
      expect(filename).toBe(`TRAQ-Assessment-${SYNTHETIC.date}.pdf`);
      expect(bytes.subarray(0, 5).toString('latin1')).toBe('%PDF-');

      const pdf = await PDFDocument.load(bytes);
      expect(pdf.getPageCount()).toBeGreaterThanOrEqual(1);
      const form = pdf.getForm();
      expect(form.getTextField('Client').getText()).toBe(SYNTHETIC.client);
      expect(form.getTextField('Tree no').getText()).toBe(SYNTHETIC.editedTreeNo);
      expect(form.getTextField('AddressTree location').getText()).toBe(SYNTHETIC.location);
      await expect(page.getByRole('button', { name: 'Export assessment options' })).toBeEnabled();
    });

    await test.step('export the comprehensive report PDF (real pdf-lib output)', async () => {
      const { filename, bytes } = await captureDownload(page, () => openExport(page, 'Generate Report'), outDir);
      expect(filename).toBe(`TRAQ-Report-Assessment-${SYNTHETIC.date}.pdf`);
      expect(bytes.subarray(0, 5).toString('latin1')).toBe('%PDF-');
      const pdf = await PDFDocument.load(bytes);
      expect(pdf.getPageCount()).toBeGreaterThanOrEqual(1);
      reportImagesBefore = countImageXObjects(pdf);
      await expect(page.getByRole('button', { name: 'Export assessment options' })).toBeEnabled();
    });

    await test.step('attach a synthetic photo via the file chooser; it survives reload and reaches the report', async () => {
      await openMediaSection(page);
      await attachSyntheticPhoto(page);
      await expectThumbnail(page);

      const stored = await readMedia(page);
      expect(stored).toHaveLength(1);
      expect(stored[0]).toMatchObject({ assessmentId, ...SYNTHETIC_PHOTO_FIELDS });
      expect(Buffer.from(stored[0].bytes).equals(SYNTHETIC_PHOTO_BYTES)).toBe(true);

      await page.reload();
      await openMediaSection(page);
      await expectThumbnail(page);

      const { bytes } = await captureDownload(page, () => openExport(page, 'Generate Report'), outDir);
      expect(bytes.subarray(0, 5).toString('latin1')).toBe('%PDF-');
      const pdf = await PDFDocument.load(bytes);
      expect(countImageXObjects(pdf)).toBeGreaterThan(reportImagesBefore);
      await expect(page.getByRole('button', { name: 'Export assessment options' })).toBeEnabled();
    });

    await test.step('download a backup from Settings', async () => {
      await page.goto('/settings/');
      const { filename, filePath, bytes } = await captureDownload(
        page,
        () => page.getByRole('button', { name: 'Download Backup' }).click(),
        outDir
      );
      expect(filename).toMatch(/^[0-9]{4}-[0-9]{2}-[0-9]{2}_traq-assessment-backup[.]json$/);
      await expect(page.getByText('Backup download started')).toBeVisible();

      const backup = JSON.parse(bytes.toString('utf8')) as {
        format: string;
        version: number;
        assessments: StoredAssessment[];
        media: Array<{
          assessmentId: string;
          filename: string;
          mimeType: string;
          type: string;
          caption: string;
          data: string;
        }>;
      };
      expect(backup.format).toBe('traq-assessment-backup');
      expect(backup.version).toBe(1);
      expect(backup.assessments.map((record) => record.id)).toEqual([assessmentId]);
      expect(backup.assessments[0].header.client).toBe(SYNTHETIC.client);
      expect(backup.assessments[0].header.treeNo).toBe(SYNTHETIC.editedTreeNo);
      expect(backup.media).toHaveLength(1);
      expect(backup.media[0]).toMatchObject({ assessmentId, ...SYNTHETIC_PHOTO_FIELDS });
      expect(Buffer.from(backup.media[0].data, 'base64').equals(SYNTHETIC_PHOTO_BYTES)).toBe(true);
      backupPath = filePath;
    });

    await test.step('restore the backup into a second clean context', async () => {
      second = await newGuardedContext(browser);
      const restorePage = second.page;
      await restorePage.goto('/');
      await expect(restorePage.getByText('No assessments yet')).toBeVisible();

      await restorePage.goto('/settings/');
      await restorePage.getByLabel('Restore a TRAQ backup').setInputFiles(backupPath);
      await expect(restorePage.getByText('Restored 1 assessments. Skipped 0 already present.')).toBeVisible();

      await restorePage.goto('/');
      await restorePage.getByText(SYNTHETIC.location).click();
      await expect(restorePage).toHaveURL((url) => url.searchParams.get('id') === assessmentId);
      await expect(field(restorePage, 'header.treeNo')).toHaveValue(SYNTHETIC.editedTreeNo);
      await expect(field(restorePage, 'header.client')).toHaveValue(SYNTHETIC.client);

      await openMediaSection(restorePage);
      await expectThumbnail(restorePage);
      const restored = await readMedia(restorePage);
      expect(restored).toHaveLength(1);
      expect(restored[0]).toMatchObject({ assessmentId, ...SYNTHETIC_PHOTO_FIELDS });
      expect(Buffer.from(restored[0].bytes).equals(SYNTHETIC_PHOTO_BYTES)).toBe(true);
    });

    await test.step('re-restoring into the original context preserves the existing record', async () => {
      await page.goto('/settings/');
      await page.getByLabel('Restore a TRAQ backup').setInputFiles(backupPath);
      await expect(page.getByText('Restored 0 assessments. Skipped 1 already present.')).toBeVisible();
      expect(await readAssessments(page)).toHaveLength(1);
      expect(await readMedia(page)).toHaveLength(1);
    });

    await test.step('no failure dialogs and no Supabase traffic', async () => {
      for (const guarded of [first, second]) {
        if (!guarded) continue;
        expect(guarded.dialogs, 'export/save failure alerts').toEqual([]);
        expect(
          guarded.nextSegmentFailures,
          'static export must serve every __next*.txt segment the client requests'
        ).toEqual([]);
        expect(guarded.blocked.filter((url) => /unpkg\.com|leaflet.*\.css/i.test(url)),
          'map styles and marker assets must be packaged for offline use').toEqual([]);
        expect(
          guarded.blocked.filter((url) => /supabase/i.test(url)),
          'signed-out offline flow must not try to reach Supabase'
        ).toEqual([]);
      }
    });
  } finally {
    await testInfo.attach('blocked-external-requests.json', {
      body: JSON.stringify({ first: first.blocked, second: second?.blocked ?? [] }, null, 2),
      contentType: 'application/json',
    });
    await second?.context.close();
    await first.context.close();
  }
});
