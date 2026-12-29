/**
 * The ISA TRAQ form is not bundled with the app or the repo. E2E tests import
 * this synthetic fillable PDF instead: it has the field names the filler and
 * the import validator use, and none of ISA's content.
 */
import { expect, type Page } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';

const FIELD_NAMES = ['Client', 'Date', 'AddressTree location', 'Tree no', 'Tree species', 'dbh'];

export async function syntheticTraqFormPdf(): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage();
  const form = pdf.getForm();
  FIELD_NAMES.forEach((name, i) =>
    form.createTextField(name).addToPage(page, { x: 20, y: 700 - i * 30, width: 300, height: 20 })
  );
  return Buffer.from(await pdf.save());
}

/** Imports the synthetic form through Settings → Official TRAQ Form (real UI, real IndexedDB). */
export async function importSyntheticTraqForm(page: Page, settingsUrl = '/settings/'): Promise<void> {
  await page.goto(settingsUrl);
  await page.getByLabel('Import the TRAQ form PDF').setInputFiles({
    name: 'synthetic-traq-form.pdf',
    mimeType: 'application/pdf',
    buffer: await syntheticTraqFormPdf(),
  });
  await expect(page.getByTestId('traq-form-status')).toContainText('Imported: synthetic-traq-form.pdf');
}
