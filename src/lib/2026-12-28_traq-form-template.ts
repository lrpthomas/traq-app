/**
 * The ISA TRAQ form PDF is copyrighted by the International Society of
 * Arboriculture. The app does not ship it. Each user downloads the official
 * form from ISA and imports it here; the copy stays on their device only
 * (IndexedDB) and is never uploaded, synced or included in backups.
 */
import { PDFDocument } from 'pdf-lib';
import { db } from '@/lib/db';

/** ISA's TRAQ page, where the official Tree Risk Assessment Form is published. */
export const ISA_TRAQ_FORM_URL =
  'https://www.isa-arbor.com/Credentials/Types-of-Credentials/ISA-Tree-Risk-Assessment-Qualification';

export const TRAQ_TEMPLATE_ID = 'traq-form';

/** Largest file accepted for import. The real form is well under this. */
export const MAX_TEMPLATE_BYTES = 20 * 1024 * 1024;

/** Fields that the official fillable form has and that the filler depends on. */
export const REQUIRED_TEMPLATE_FIELDS = ['Client', 'AddressTree location', 'Tree species'] as const;

export interface FormTemplate {
  id: string;
  fileName: string;
  size: number;
  importedAt: string;
  fieldCount: number;
  bytes: Uint8Array;
}

export type FormTemplateInfo = Omit<FormTemplate, 'bytes'>;

export class TraqTemplateMissingError extends Error {
  constructor() {
    super('Import the official ISA TRAQ form in Settings before filling it.');
    this.name = 'TraqTemplateMissingError';
  }
}

export class TraqTemplateInvalidError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TraqTemplateInvalidError';
  }
}

/** Checks that the bytes are a fillable PDF with the TRAQ form's fields; returns the field count. */
export async function validateTraqTemplate(bytes: Uint8Array): Promise<number> {
  if (bytes.byteLength === 0) throw new TraqTemplateInvalidError('That file is empty.');
  if (bytes.byteLength > MAX_TEMPLATE_BYTES) {
    throw new TraqTemplateInvalidError('That file is too large to be the TRAQ form.');
  }
  const magic = String.fromCharCode(...bytes.subarray(0, 5));
  if (magic !== '%PDF-') throw new TraqTemplateInvalidError('That file is not a PDF.');

  let names: string[];
  try {
    const pdf = await PDFDocument.load(bytes);
    names = pdf.getForm().getFields().map((f) => f.getName());
  } catch {
    throw new TraqTemplateInvalidError('That PDF could not be read. It may be encrypted or damaged.');
  }
  if (names.length === 0) {
    throw new TraqTemplateInvalidError('That PDF has no fillable fields. Download the fillable version of the form from ISA.');
  }
  const present = new Set(names);
  if (!REQUIRED_TEMPLATE_FIELDS.every((name) => present.has(name))) {
    throw new TraqTemplateInvalidError(
      "That PDF doesn't match the ISA Tree Risk Assessment Form. Download the fillable form from ISA and try again."
    );
  }
  return names.length;
}

export async function importTraqTemplate(file: { name: string; arrayBuffer(): Promise<ArrayBuffer> }): Promise<FormTemplateInfo> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const fieldCount = await validateTraqTemplate(bytes);
  const record: FormTemplate = {
    id: TRAQ_TEMPLATE_ID,
    fileName: file.name || 'traq-form.pdf',
    size: bytes.byteLength,
    importedAt: new Date().toISOString(),
    fieldCount,
    bytes,
  };
  await db.formTemplates.put(record);
  return toInfo(record);
}

export async function getTraqTemplateInfo(): Promise<FormTemplateInfo | null> {
  const record = await db.formTemplates.get(TRAQ_TEMPLATE_ID);
  return record ? toInfo(record) : null;
}

/** Returns the imported form's bytes, or throws TraqTemplateMissingError. */
export async function loadTraqTemplateBytes(): Promise<Uint8Array> {
  const record = await db.formTemplates.get(TRAQ_TEMPLATE_ID);
  if (!record) throw new TraqTemplateMissingError();
  return record.bytes;
}

export async function removeTraqTemplate(): Promise<void> {
  await db.formTemplates.delete(TRAQ_TEMPLATE_ID);
}

function toInfo({ bytes: _bytes, ...info }: FormTemplate): FormTemplateInfo {
  void _bytes;
  return info;
}
