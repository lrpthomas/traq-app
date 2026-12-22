// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { PDFDocument, PDFDict, PDFName, PDFArray, PDFRawStream, decodePDFRawStream } from 'pdf-lib';
import { createDbhReading } from '@lrp/field-tools';
import { createEmptyAssessment } from '@/hooks/useAssessment';
import { appendFieldReading, applyDbhReading } from './2026-10-27_field-readings';
import { appendFieldReadingsPDF } from './2026-10-27_field-readings-pdf';

describe('lossless field readings PDF appendix', () => {
  it('includes readable appendix pages and an exact JSON attachment including Unicode and unknown keys', async () => {
    const reading = createDbhReading({ inputMode: 'circumference', inputValueM: 1.5, heightConfirmed: true, notes: 'Synthetic tree 🌲' });
    reading.futureMetadata = { retained: true };
    const assessment = applyDbhReading(appendFieldReading(createEmptyAssessment(), reading), reading.id, 'cm');
    const pdf = await PDFDocument.create(); pdf.addPage();
    await appendFieldReadingsPDF(pdf, assessment);
    const loaded = await PDFDocument.load(await pdf.save());
    expect(loaded.getPageCount()).toBeGreaterThan(1);
    const names = loaded.catalog.lookup(PDFName.of('Names'), PDFDict).lookup(PDFName.of('EmbeddedFiles'), PDFDict).lookup(PDFName.of('Names'), PDFArray);
    const file = names.lookup(1, PDFDict), stream = file.lookup(PDFName.of('EF'), PDFDict).lookup(PDFName.of('F')) as PDFRawStream;
    const payload = JSON.parse(new TextDecoder().decode(decodePDFRawStream(stream).decode()));
    expect(payload.fieldReadings).toEqual([reading]);
    expect(payload.fieldReadingApplications).toEqual(assessment.fieldReadingApplications);
    expect(payload.assessmentId).toBe(assessment.id);
  });

  it('leaves existing PDFs unchanged when the assessment has no toolbox readings', async () => {
    const pdf = await PDFDocument.create(); pdf.addPage();
    await appendFieldReadingsPDF(pdf, createEmptyAssessment());
    expect(pdf.getPageCount()).toBe(1);
    expect(pdf.catalog.get(PDFName.of('Names'))).toBeUndefined();
  });
});
