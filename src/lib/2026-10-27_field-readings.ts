import { validateReading, type FieldReading } from '@lrp/field-tools';
import type { Assessment, FieldReadingApplication } from '@/types/traq';

export type DbhUnit = FieldReadingApplication['unit'];
export const FIELD_TOOL_LABELS = {
  measure: 'Measure', level: 'Level', compass: 'Compass', elevation: 'Elevation', dbh: 'DBH tape',
} as const;

/** Append-only capture; duplicate callbacks cannot replace an existing reading. */
export function appendFieldReading(assessment: Assessment, reading: FieldReading): Assessment {
  if (assessment.status !== 'draft') throw new Error('Completed assessments are preserved. Create a draft for new readings.');
  validateReading(reading);
  const existing = assessment.fieldReadings?.find(item => item.id === reading.id);
  if (existing) {
    if (JSON.stringify(existing) !== JSON.stringify(reading)) throw new Error('A different reading already uses this ID. The saved reading was preserved.');
    return assessment;
  }
  return { ...assessment, fieldReadings: [...(assessment.fieldReadings || []), structuredClone(reading)], updatedAt: new Date() };
}

export function dbhText(reading: FieldReading, unit: DbhUnit): string {
  validateReading(reading);
  if (reading.kind !== 'dbh' || reading.unit !== 'm' || reading.value <= 0) throw new Error('Choose a valid diameter reading.');
  const factor = unit === 'in' ? 1 / 0.0254 : unit === 'cm' ? 100 : 1;
  return `${Number((reading.value * factor).toFixed(unit === 'm' ? 4 : 2))} ${unit}`;
}

/** Applying a diameter is explicit and records the replaced text without altering the raw reading. */
export function applyDbhReading(assessment: Assessment, readingId: string, unit: DbhUnit): Assessment {
  if (assessment.status !== 'draft') throw new Error('Completed assessments are preserved. Create a draft to apply a reading.');
  const reading = assessment.fieldReadings?.find(item => item.id === readingId);
  if (!reading) throw new Error('Save this diameter reading to the assessment first.');
  const value = dbhText(reading, unit);
  const application: FieldReadingApplication = { readingId, fieldPath: 'header.dbh', value, unit,
    previousValue: assessment.header.dbh, appliedAt: new Date().toISOString() };
  return { ...assessment, header: { ...assessment.header, dbh: value },
    fieldReadingApplications: [...(assessment.fieldReadingApplications || []), application], updatedAt: new Date() };
}

/** Stable readable metadata; preserve unknown details verbatim in the assessment and export. */
export function readingMetadata(reading: FieldReading): string[] {
  const details = reading.details || {};
  const lines = [`Method: ${reading.method}`, `Quality: ${reading.estimated ? 'Estimated' : 'Recorded'}; verify for the intended use`, `Captured: ${reading.capturedAt}`];
  for (const [key, value] of Object.entries(details)) {
    lines.push(`${key}: ${typeof value === 'string' ? value : JSON.stringify(value)}`);
  }
  return lines;
}
