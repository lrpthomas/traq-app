import { db, type TraqDatabase } from '@/lib/db';
import type { Assessment } from '@/types/traq';

/** Fork the current durable assessment and all media in one transaction. The original is never written. */
export async function createFieldToolDraft(sourceId: string, store: TraqDatabase = db): Promise<Assessment> {
  return store.transaction('rw', store.assessments, store.media, async () => {
    const source = await store.assessments.get(sourceId);
    if (!source) throw new Error('Save the source assessment before creating a draft.');
    const media = await store.media.where('assessmentId').equals(sourceId).toArray();
    const ids = new Map(media.map(item => [item.id, crypto.randomUUID()]));
    if (source.mediaIds.some(id => !ids.has(id))) throw new Error('A source attachment is missing. The original was preserved; restore its backup before creating a draft.');
    const id = crypto.randomUUID(), now = new Date();
    const draft: Assessment = { ...structuredClone(source), id, status: 'draft', createdAt: now, updatedAt: now,
      mediaIds: source.mediaIds.map(oldId => ids.get(oldId)!),
      fieldToolDraftOf: { assessmentId: source.id, sourceUpdatedAt: source.updatedAt.toISOString(), createdAt: now.toISOString() } };
    delete draft.mirror;
    await store.assessments.add(draft);
    await store.media.bulkAdd(media.map(item => ({ ...item, id: ids.get(item.id)!, assessmentId: id })));
    return draft;
  });
}
