import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { formatReading } from '@lrp/field-tools';
import type { Assessment } from '@/types/traq';
import { FIELD_TOOL_LABELS, readingMetadata } from './2026-10-27_field-readings';

// The standard PDF font cannot encode arbitrary Unicode. Escapes keep every character identifiable.
const printable = (text: string) => [...text].map(char => {
  const code = char.codePointAt(0)!;
  return code >= 32 && code <= 126 ? char : char === '\n' ? '\n' : `\\u{${code.toString(16)}}`;
}).join('');

/** Both PDF formats carry a readable appendix and an exact JSON attachment for lossless recovery. */
export async function appendFieldReadingsPDF(pdf: PDFDocument, assessment: Assessment): Promise<void> {
  if (!assessment.fieldReadings?.length && !assessment.fieldReadingApplications?.length) return;
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  let page = pdf.addPage([612, 792]), y = 742;
  const line = (value: string, heading = false) => {
    const selected = heading ? bold : font, size = heading ? 12 : 9;
    for (const sourceLine of printable(value).split('\n')) {
      let rest = sourceLine || ' ';
      while (rest) {
        let length = rest.length;
        while (length > 1 && selected.widthOfTextAtSize(rest.slice(0, length), size) > 512) length--;
        if (y < 58) { page = pdf.addPage([612, 792]); y = 742; }
        page.drawText(rest.slice(0, length), { x: 50, y, size, font: selected, color: rgb(0.12, 0.16, 0.18) });
        y -= heading ? 18 : 13;
        rest = rest.slice(length);
      }
    }
  };
  line('Field toolbox readings', true);
  line(`Assessment: ${assessment.id}`);
  line('Sensor readings are estimates. Check method, reference and accuracy before relying on a value.');
  line('The attached field-readings.json retains the complete readings and application history.');
  for (const reading of assessment.fieldReadings || []) {
    y -= 10;
    line(`${FIELD_TOOL_LABELS[reading.kind] || reading.kind}: ${formatReading(reading)}`, true);
    line(`Reading ID: ${reading.id}`);
    for (const item of readingMetadata(reading)) line(item);
  }
  for (const application of assessment.fieldReadingApplications || []) {
    y -= 10;
    line(`Applied DBH: ${application.value}`, true);
    line(`Reading ID: ${application.readingId}; applied ${application.appliedAt}`);
    line(`Replaced DBH text: ${application.previousValue || '(blank)'}`);
  }
  const payload = { schemaVersion: 1, assessmentId: assessment.id, fieldReadings: assessment.fieldReadings || [],
    fieldReadingApplications: assessment.fieldReadingApplications || [], fieldToolDraftOf: assessment.fieldToolDraftOf };
  await pdf.attach(new TextEncoder().encode(JSON.stringify(payload, null, 2)), 'field-readings.json',
    { mimeType: 'application/json', description: 'Complete TRAQ field toolbox readings and application history' });
}
