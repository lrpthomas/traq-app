import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { PDFDocument, PDFDict, PDFName, PDFArray, PDFRawStream, decodePDFRawStream } from 'pdf-lib';
import { startStaticServer } from './2026-10-20_static-server';
import { importSyntheticTraqForm } from './2026-12-28_synthetic-traq-form';

async function records(page: Page) {
  return page.evaluate(() => new Promise<Array<{ id: string; header: { dbh: string }; fieldReadings?: Array<{ kind: string; value: number; details: Record<string, unknown> }>; fieldReadingApplications?: unknown[] }>>((resolve, reject) => {
    const opening = indexedDB.open('TRAQDatabase'); opening.onerror = () => reject(opening.error);
    opening.onsuccess = () => { const database = opening.result, read = database.transaction('assessments').objectStore('assessments').getAll();
      read.onsuccess = () => { database.close(); resolve(read.result); }; read.onerror = () => reject(read.error); };
  }));
}

test('tool readings survive save, reload, both PDF formats and backup/restore with all external traffic blocked', async ({ browser }) => {
  const server = await startStaticServer('out');
  const context = await browser.newContext({ viewport: { width: 412, height: 915 }, serviceWorkers: 'block', acceptDownloads: true });
  await context.route('**/*', route => new URL(route.request().url()).origin === server.baseURL ? route.continue() : route.abort('blockedbyclient'));
  await context.routeWebSocket(/.*/, socket => socket.close());
  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'geolocation', { configurable: true, value: { getCurrentPosition: (success: (position: unknown) => void) => success({
      coords: { latitude: 0, longitude: 0, accuracy: 1, altitude: 55, altitudeAccuracy: 12 }, timestamp: Date.now(),
    }) } });
  });
  const page = await context.newPage(), errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    await importSyntheticTraqForm(page, server.baseURL + '/settings/');
    await page.goto(server.baseURL + '/assessment/new/');
    await page.getByTestId('field-toolbox').locator('summary').first().click();
    await page.getByRole('button', { name: 'DBH tape', exact: true }).click();
    let dialog = page.getByRole('dialog');
    await expect(dialog.getByLabel('Measurement height', { exact: true })).toHaveValue('54');
    await dialog.getByRole('combobox', { name: 'Value unit', exact: true }).selectOption('in');
    await dialog.getByLabel('Circumference or diameter value').fill(String(24 * Math.PI));
    await dialog.getByRole('button', { name: 'Use reading', exact: true }).click();
    await expect(dialog.getByRole('status')).toContainText('confirmed height');
    await dialog.getByLabel('I checked the measurement height and reference on this tree').check();
    await dialog.getByRole('button', { name: 'Use reading', exact: true }).click();
    await expect(page.getByTestId('field-toolbox').locator('summary').first()).toContainText('1 readings');
    await expect(page.locator('[id="header.dbh"]')).toHaveValue('');
    await page.getByLabel('DBH application units').selectOption('in');
    await page.getByRole('button', { name: 'Use DBH: 24 in' }).click();
    await expect(page.locator('[id="header.dbh"]')).toHaveValue('24 in');

    for (const [tool, value] of [['Measure', '6'], ['Level', '-2'], ['Compass', '91']]) {
      await page.getByRole('button', { name: tool, exact: true }).click(); dialog = page.getByRole('dialog');
      await dialog.getByLabel('Measured value', { exact: true }).fill(value);
      if (tool === 'Compass') await dialog.getByRole('combobox', { name: 'Manual north reference', exact: true }).selectOption('true');
      await dialog.getByRole('button', { name: 'Use reading', exact: true }).click();
    }
    await page.getByRole('button', { name: 'Elevation', exact: true }).click(); dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: 'Read browser sensor' }).click();
    await expect(dialog.getByRole('status')).toContainText('browser-geolocation');
    await dialog.getByRole('button', { name: 'Use reading', exact: true }).click();
    await page.getByRole('button', { name: 'DBH tape', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Cancel', exact: true }).click();
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect.poll(async () => (await records(page))[0]?.fieldReadings?.length).toBe(5);
    const saved = (await records(page))[0];
    expect(saved.header.dbh).toBe('24 in'); expect(saved.fieldReadingApplications).toHaveLength(1);
    expect(saved.fieldReadings?.find(item => item.kind === 'compass')?.details.reference).toBe('true');
    expect(saved.fieldReadings?.find(item => item.kind === 'elevation')?.details.verticalAccuracyM).toBe(12);
    await page.goto(server.baseURL + '/assessment/edit/?id=' + saved.id);
    await page.getByTestId('field-toolbox').locator('summary').first().click();
    await expect(page.getByTestId('field-toolbox').locator('summary').first()).toContainText('5 readings');
    await page.screenshot({ path: test.info().outputPath('2026-10-27_field-toolbox.png'), fullPage: true });

    for (const label of ['Fill TRAQ Form', 'Generate Report']) {
      await page.getByRole('button', { name: 'Export assessment options' }).click();
      const pending = page.waitForEvent('download'); await page.getByRole('menuitem', { name: label }).click();
      const download = await pending, path = await download.path(); expect(path).toBeTruthy();
      const pdf = await PDFDocument.load(await readFile(path!));
      const names = pdf.catalog.lookup(PDFName.of('Names'), PDFDict).lookup(PDFName.of('EmbeddedFiles'), PDFDict).lookup(PDFName.of('Names'), PDFArray);
      const file = names.lookup(1, PDFDict), stream = file.lookup(PDFName.of('EF'), PDFDict).lookup(PDFName.of('F')) as PDFRawStream;
      const payload = JSON.parse(new TextDecoder().decode(decodePDFRawStream(stream).decode()));
      expect(payload.fieldReadings).toEqual(saved.fieldReadings);
      expect(payload.fieldReadingApplications).toEqual(saved.fieldReadingApplications);
    }
    await page.goto(server.baseURL + '/settings/');
    const pending = page.waitForEvent('download'); await page.getByRole('button', { name: 'Download Backup' }).click();
    const backupFile = await (await pending).path(), backupBytes = await readFile(backupFile!);
    expect(JSON.parse(backupBytes.toString()).assessments[0].fieldReadings).toEqual(saved.fieldReadings);
    const restored = await browser.newContext({ serviceWorkers: 'block' });
    try {
      await restored.route('**/*', route => new URL(route.request().url()).origin === server.baseURL ? route.continue() : route.abort('blockedbyclient'));
      await restored.routeWebSocket(/.*/, socket => socket.close());
      const second = await restored.newPage(); await second.goto(server.baseURL + '/settings/');
      await second.getByLabel('Restore a TRAQ backup').setInputFiles({ name: '2026-10-27_synthetic-field-readings.json', mimeType: 'application/json', buffer: backupBytes });
      await expect(second.getByRole('status').filter({ hasText: 'Restored 1 assessments' })).toBeVisible();
      const imported = (await records(second))[0]; expect(imported.fieldReadings).toEqual(saved.fieldReadings);
      expect(imported.fieldReadingApplications).toEqual(saved.fieldReadingApplications);
    } finally { await restored.close(); }
    expect(errors).toEqual([]);
  } finally { await context.close(); await server.close(); }
});
