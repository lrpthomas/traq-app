// @vitest-environment node
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '@/lib/db';
import { createEmptyAssessment } from '@/hooks/useAssessment';
import { exportAssessmentBackup, parseAssessmentBackup, restoreAssessmentBackup } from './2026-10-17_assessment-backup';

beforeEach(async () => {
  await db.assessments.clear();
  await db.media.clear();
});

describe('assessment backup and restore', () => {
  it('round-trips an unfinished assessment, GPS, sketch and binary attachment', async () => {
    const assessment = createEmptyAssessment();
    const id = crypto.randomUUID();
    assessment.treeSketch = 'data:image/png;base64,c2tldGNo';
    assessment.gpsLocation = { latitude: 38, longitude: -121, address: '', timestamp: new Date() };
    assessment.mediaIds = [id];
    await db.assessments.add(assessment);
    await db.media.add({ id, assessmentId: assessment.id, type: 'photo', filename: 'tree.jpg',
      mimeType: 'image/jpeg', caption: 'Trunk', createdAt: new Date(),
      blob: new Blob([new Uint8Array([0, 127, 255])], { type: 'image/jpeg' }),
    });
    const backup = await exportAssessmentBackup();
    await db.assessments.clear();
    await db.media.clear();
    expect(await restoreAssessmentBackup(backup)).toEqual({ restored: 1, skipped: 0 });
    expect(await db.assessments.get(assessment.id)).toEqual(assessment);
    const media = await db.media.get(id);
    expect(new Uint8Array(await media!.blob.arrayBuffer())).toEqual(new Uint8Array([0, 127, 255]));
    expect(media?.caption).toBe('Trunk');
  });

  it('preserves current edits when restoring the same backup twice', async () => {
    const assessment = createEmptyAssessment();
    await db.assessments.add(assessment);
    const backup = await exportAssessmentBackup();
    await db.assessments.update(assessment.id, { notes: 'Newer field observations' });
    expect(await restoreAssessmentBackup(backup)).toEqual({ restored: 0, skipped: 1 });
    expect((await db.assessments.get(assessment.id))?.notes).toBe('Newer field observations');
  });

  it('rejects malformed or incomplete backups before importing any record', async () => {
    const assessment = createEmptyAssessment();
    assessment.mediaIds = [crypto.randomUUID()];
    const backup = JSON.stringify({ format: 'traq-assessment-backup', version: 1, assessments: [assessment], media: [] });
    await expect(restoreAssessmentBackup(backup)).rejects.toThrow('missing referenced attachments');
    expect(await db.assessments.count()).toBe(0);
    expect(() => parseAssessmentBackup('{')).toThrow();
    expect(() => parseAssessmentBackup('{"version":99}')).toThrow();
  });

  it('rolls back all new assessments if an attachment ID conflicts', async () => {
    const original = createEmptyAssessment();
    const incoming = createEmptyAssessment();
    const id = crypto.randomUUID();
    await db.assessments.add(original);
    await db.media.add({ id, assessmentId: original.id, type: 'photo', filename: 'existing.jpg',
      mimeType: 'image/jpeg', caption: '', createdAt: new Date(), blob: new Blob(['existing']) });
    const backup = JSON.stringify({ format: 'traq-assessment-backup', version: 1,
      assessments: [incoming], media: [{ id, assessmentId: incoming.id, type: 'photo', filename: 'incoming.jpg',
        mimeType: 'image/jpeg', caption: '', createdAt: new Date(), data: btoa('incoming') }] });
    await expect(restoreAssessmentBackup(backup)).rejects.toThrow();
    expect(await db.assessments.get(incoming.id)).toBeUndefined();
    expect((await db.media.get(id))?.filename).toBe('existing.jpg');
  });
});
