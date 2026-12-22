import Dexie from 'dexie';
import { db } from '@/lib/db';
import { serializeAssessment } from './2026-10-27_canopy-contract';
import type { Assessment } from '@/types/traq';

/** Called inside the editor's write transaction; never replaces the saved assessment. */
export async function preserveEditorRecovery(snapshot: Assessment): Promise<void> {
  const media = await db.media.where('assessmentId').equals(snapshot.id).toArray();
  const payload = await Dexie.waitFor(serializeAssessment(snapshot, media));
  await db.canopyHistory.add({ key: 'editor-recovery:' + crypto.randomUUID(), scope: 'editor-recovery',
    tupleKey: snapshot.id, revision: 0, payload, deleted: false });
}

/** Save + owned outbox intent are one transaction, including while the connector is signed out. */
export async function canopyLocalWrite<T>(assessmentId: string, write: () => Promise<T>): Promise<T> {
  return db.transaction('rw', [db.assessments, db.media, db.canopyLinks, db.canopyMeta, db.canopyHistory], async () => {
    const links = await db.canopyLinks.where('localId').equals(assessmentId).toArray();
    const previous = links.length ? await db.assessments.get(assessmentId) : undefined;
    if (previous?.status === 'complete') {
      const media = await db.media.where('assessmentId').equals(assessmentId).toArray();
      const payload = await Dexie.waitFor(serializeAssessment(previous, media));
      for (const link of links) await db.canopyHistory.add({ key: `local:${link.key}:${crypto.randomUUID()}`, scope: link.scope,
        tupleKey: link.key, revision: link.remoteRevision, payload, deleted: false });
    }
    const result = await write();
    for (const link of links) await db.canopyMeta.put({ id: 'dirty:' + link.key, value: new Date().toISOString() + ':' + crypto.randomUUID() });
    return result;
  });
}
