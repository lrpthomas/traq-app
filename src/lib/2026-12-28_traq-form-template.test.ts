// @vitest-environment node
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { db } from '@/lib/db';
import { createEmptyAssessment } from '@/hooks/useAssessment';
import { generateFilledPDF } from './pdfGenerator';
import {
  REQUIRED_TEMPLATE_FIELDS,
  TraqTemplateInvalidError,
  TraqTemplateMissingError,
  getTraqTemplateInfo,
  importTraqTemplate,
  loadTraqTemplateBytes,
  removeTraqTemplate,
  validateTraqTemplate,
} from './2026-12-28_traq-form-template';

/** Synthetic fillable PDF with the TRAQ field names; not the ISA form. */
async function syntheticForm(fieldNames: readonly string[] = [...REQUIRED_TEMPLATE_FIELDS, 'Tree no']): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage();
  const form = pdf.getForm();
  fieldNames.forEach((name, i) => form.createTextField(name).addToPage(page, { x: 20, y: 700 - i * 30, width: 200, height: 20 }));
  return pdf.save();
}

function asFile(bytes: Uint8Array, name = 'synthetic-traq.pdf') {
  return { name, arrayBuffer: async () => bytes.slice().buffer as ArrayBuffer };
}

beforeEach(async () => { await db.open(); });
afterEach(async () => { await db.delete(); });

describe('user-imported TRAQ form template', () => {
  it('has no bundled form: filling before import throws TraqTemplateMissingError', async () => {
    await expect(loadTraqTemplateBytes()).rejects.toBeInstanceOf(TraqTemplateMissingError);
    await expect(generateFilledPDF(createEmptyAssessment())).rejects.toBeInstanceOf(TraqTemplateMissingError);
    expect(await getTraqTemplateInfo()).toBeNull();
  });

  it('imports a matching fillable PDF, fills it, and can be removed', async () => {
    const info = await importTraqTemplate(asFile(await syntheticForm()));
    expect(info).toMatchObject({ fileName: 'synthetic-traq.pdf', fieldCount: 4 });
    expect(info).not.toHaveProperty('bytes');
    expect(await getTraqTemplateInfo()).toMatchObject({ fileName: 'synthetic-traq.pdf' });

    const assessment = createEmptyAssessment();
    assessment.header.client = 'Synthetic Client';
    assessment.header.treeNo = 'S-1';
    const filled = await PDFDocument.load(await generateFilledPDF(assessment));
    expect(filled.getForm().getTextField('Client').getText()).toBe('Synthetic Client');
    expect(filled.getForm().getTextField('Tree no').getText()).toBe('S-1');

    await removeTraqTemplate();
    await expect(loadTraqTemplateBytes()).rejects.toBeInstanceOf(TraqTemplateMissingError);
  });

  it.each([
    ['empty file', async () => new Uint8Array()],
    ['non-PDF', async () => new TextEncoder().encode('not a pdf at all')],
    ['PDF without fields', async () => { const p = await PDFDocument.create(); p.addPage(); return p.save(); }],
    ['PDF with unrelated fields', async () => syntheticForm(['Name', 'Signature'])],
  ])('rejects %s and stores nothing', async (_label, make) => {
    const bytes = await make();
    await expect(validateTraqTemplate(bytes)).rejects.toBeInstanceOf(TraqTemplateInvalidError);
    await expect(importTraqTemplate(asFile(bytes))).rejects.toBeInstanceOf(TraqTemplateInvalidError);
    expect(await getTraqTemplateInfo()).toBeNull();
  });
});
