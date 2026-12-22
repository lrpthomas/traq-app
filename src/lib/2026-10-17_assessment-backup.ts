import { z } from 'zod';
import { db } from '@/lib/db';
import { assessmentSchema, headerInfoSchema } from '@/lib/validation';
import type { Assessment, MediaAttachment } from '@/types/traq';

// Backups must accept unfinished drafts, including empty required header fields.
const backupAssessmentSchema = assessmentSchema.extend({
  header: headerInfoSchema.extend({
    client: z.string(), addressTreeLocation: z.string(), assessors: z.string(),
  }),
  gpsLocation: z.object({
    latitude: z.number().min(-90).max(90),
    longitude: z.number().min(-180).max(180),
    address: z.string(), timestamp: z.date(), accuracy: z.number().optional(),
  }).nullable(),
  treeSketch: z.string().optional(),
}).passthrough();

const mediaSchema = z.object({
  id: z.string().uuid(), assessmentId: z.string().uuid(),
  type: z.enum(['photo', 'video', 'document']),
  filename: z.string(), mimeType: z.string(), caption: z.string(),
  createdAt: z.date(), data: z.string(),
  location: z.object({ latitude: z.number(), longitude: z.number() }).optional(),
});

const backupSchema = z.object({
  format: z.literal('traq-assessment-backup'), version: z.literal(1),
  assessments: z.array(backupAssessmentSchema), media: z.array(mediaSchema),
});

export async function exportAssessmentBackup(): Promise<string> {
  const snapshot = await db.transaction('r', db.assessments, db.media, async () => ({
    assessments: await db.assessments.toArray(), media: await db.media.toArray(),
  }));
  const media = await Promise.all(snapshot.media.map(async ({ blob, ...attachment }) => {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = '';
    for (let offset = 0; offset < bytes.length; offset += 8192) {
      binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
    }
    const data = btoa(binary);
    return { ...attachment, data };
  }));
  return JSON.stringify({
    format: 'traq-assessment-backup', version: 1,
    exportedAt: new Date().toISOString(), assessments: snapshot.assessments, media,
  });
}

export function parseAssessmentBackup(text: string): { assessments: Assessment[]; media: MediaAttachment[] } {
  const parsed = backupSchema.parse(JSON.parse(text, (key, value) =>
    ['createdAt', 'updatedAt', 'timestamp'].includes(key) && typeof value === 'string'
      ? new Date(value) : value
  ));
  const assessmentIds = new Set(parsed.assessments.map(a => a.id));
  if (assessmentIds.size !== parsed.assessments.length ||
      new Set(parsed.media.map(m => m.id)).size !== parsed.media.length) {
    throw new Error('Backup contains duplicate record IDs.');
  }
  const media = parsed.media.map(({ data, ...attachment }) => {
    if (!assessmentIds.has(attachment.assessmentId)) throw new Error('Backup contains an attachment without its assessment.');
    const bytes = Uint8Array.from(atob(data), c => c.charCodeAt(0));
    return { ...attachment, blob: new Blob([bytes], { type: attachment.mimeType }) };
  });
  const mediaOwners = new Map(media.map(m => [m.id, m.assessmentId]));
  for (const assessment of parsed.assessments) {
    if (assessment.mediaIds.some(id => mediaOwners.get(id) !== assessment.id)) throw new Error('Backup is missing referenced attachments.');
  }
  return { assessments: parsed.assessments as Assessment[], media };
}

export async function restoreAssessmentBackup(text: string) {
  const backup = parseAssessmentBackup(text);
  return db.transaction('rw', db.assessments, db.media, async () => {
    let restored = 0;
    let skipped = 0;
    for (const assessment of backup.assessments) {
      if (await db.assessments.get(assessment.id)) { skipped++; continue; }
      await db.assessments.add(assessment);
      for (const attachment of backup.media.filter(m => m.assessmentId === assessment.id)) {
        await db.media.add(attachment);
      }
      restored++;
    }
    return { restored, skipped };
  });
}
