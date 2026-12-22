// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { createReading, createDbhReading } from '@lrp/field-tools';
import { createEmptyAssessment } from '@/hooks/useAssessment';
import { parseAssessmentBackup } from './2026-10-17_assessment-backup';
import { serializeAssessment, deserializeAssessment } from '@/services/2026-10-27_canopy-contract';
import { appendFieldReading, applyDbhReading, dbhText } from './2026-10-27_field-readings';

describe('TRAQ field readings', () => {
  it('retains complete readings, references and future JSON through backup and Canopy decoding', async () => {
    let assessment = createEmptyAssessment();
    const readings = [createReading('measure', 2.5), createReading('level', -3),
      createReading('compass', 124, { method: 'core-location-heading', details: { reference: 'magnetic', trueHeading: 130, magneticHeading: 124, accuracyDeg: 4 } }),
      createReading('elevation', 55, { method: 'browser-geolocation', details: { verticalAccuracyM: 12, reference: 'ellipsoid' } }),
      createDbhReading({ inputMode: 'circumference', inputValueM: Math.PI * 0.6096, heightConfirmed: true })];
    readings[0].futureMetadata = { nested: ['unchanged', 0, false] };
    for (const reading of readings) assessment = appendFieldReading(assessment, reading);
    assessment = applyDbhReading(assessment, readings[4].id, 'in');
    const backup = parseAssessmentBackup(JSON.stringify({ format: 'traq-assessment-backup', version: 1, assessments: [assessment], media: [] }));
    expect(backup.assessments[0].fieldReadings).toEqual(readings);
    expect(backup.assessments[0].fieldReadingApplications).toEqual(assessment.fieldReadingApplications);
    const payload = await serializeAssessment(assessment, []);
    const incoming = deserializeAssessment(payload).assessment;
    expect(incoming.fieldReadings).toEqual(readings);
    expect(incoming.fieldReadingApplications).toEqual(assessment.fieldReadingApplications);
    expect(incoming.header.dbh).toBe('24 in');
  });

  it('converts diameter units explicitly and retains the replaced DBH text and original circumference', () => {
    const source = createEmptyAssessment(); source.header.dbh = 'old tape reading';
    const reading = createDbhReading({ inputMode: 'circumference', inputValueM: Math.PI * 0.6096, heightConfirmed: true });
    const withReading = appendFieldReading(source, reading);
    expect(withReading.header.dbh).toBe('old tape reading');
    expect(dbhText(reading, 'in')).toBe('24 in'); expect(dbhText(reading, 'cm')).toBe('60.96 cm');
    expect(dbhText(reading, 'm')).toBe('0.6096 m');
    const applied = applyDbhReading(withReading, reading.id, 'cm');
    expect(applied.header.dbh).toBe('60.96 cm');
    expect(applied.fieldReadingApplications?.[0]).toMatchObject({ readingId: reading.id, previousValue: 'old tape reading', value: '60.96 cm', unit: 'cm' });
    expect(applied.fieldReadings).toEqual([reading]);
    expect(source.header.dbh).toBe('old tape reading');
  });

  it('refuses invalid or replacement callbacks and completed-assessment mutation', () => {
    const reading = createReading('measure', 2), source = appendFieldReading(createEmptyAssessment(), reading);
    expect(appendFieldReading(source, structuredClone(reading))).toBe(source);
    expect(() => appendFieldReading(source, { ...reading, value: 3 })).toThrow('different reading');
    expect(() => appendFieldReading(source, { ...reading, value: NaN })).toThrow();
    expect(() => applyDbhReading(source, reading.id, 'in')).toThrow('diameter');
    source.status = 'complete';
    expect(() => appendFieldReading(source, createReading('level', 0))).toThrow('Completed');
    expect(() => applyDbhReading(source, reading.id, 'in')).toThrow('Completed');
    expect(source.fieldReadings).toEqual([reading]);
  });
});
