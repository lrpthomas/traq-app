// @vitest-environment node
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { createReading } from '@lrp/field-tools';
import { createTraqDatabase, type TraqDatabase } from '@/lib/db';
import { createEmptyAssessment } from '@/hooks/useAssessment';
import { createFieldToolDraft } from './2026-10-27_field-tool-draft';
import { serializeAssessment, deserializeAssessment } from './2026-10-27_canopy-contract';

const databases: TraqDatabase[] = [];
afterEach(async () => { for (const store of databases.splice(0)) await store.delete(); });
function database() { const store = createTraqDatabase('field-tools-' + crypto.randomUUID()); databases.push(store); return store; }

describe('completed TRAQ field-tool drafts', () => {
  it('preserves the complete source, readings and photos while creating distinct valid draft identities', async () => {
    const store = database(), source = createEmptyAssessment(); source.status = 'complete';
    source.fieldReadings = [createReading('compass', 32, { details: { reference: 'magnetic' } })];
    source.notes = 'Complete historical inspection';
    const media = [1, 2].map(index => ({ id: crypto.randomUUID(), assessmentId: source.id, type: 'photo' as const,
      filename: `synthetic-${index}.jpg`, mimeType: 'image/jpeg', caption: 'preserve', createdAt: new Date(), blob: new Blob([new Uint8Array([0, index, 255])]) }));
    source.mediaIds = media.map(item => item.id);
    Object.assign(source, { futureData: { values: ['retain', 0] } });
    await store.assessments.add(source); await store.media.bulkAdd(media);
    const draft = await createFieldToolDraft(source.id, store);
    const copiedMedia = await store.media.where('assessmentId').equals(draft.id).toArray();
    expect(draft.id).not.toBe(source.id); expect(draft.status).toBe('draft');
    expect(draft.fieldReadings).toEqual(source.fieldReadings);
    expect(draft).toHaveProperty('futureData', { values: ['retain', 0] });
    expect(draft.fieldToolDraftOf?.assessmentId).toBe(source.id);
    expect(copiedMedia).toHaveLength(2);
    for (const item of copiedMedia) {
      expect(source.mediaIds).not.toContain(item.id);
      expect(await item.blob.arrayBuffer()).toEqual(await media.find(original => original.filename === item.filename)!.blob.arrayBuffer());
    }
    expect(deserializeAssessment(await serializeAssessment(draft, copiedMedia)).assessment.mediaIds).toEqual(draft.mediaIds);
    expect(await store.assessments.get(source.id)).toEqual(source);
    expect(await store.canopyLinks.count()).toBe(0); // Explicit Canopy inclusion remains separate.
  });

  it('leaves the source alone if a referenced attachment is missing', async () => {
    const store = database(), source = createEmptyAssessment(); source.status = 'complete'; source.mediaIds = [crypto.randomUUID()];
    await store.assessments.add(source);
    await expect(createFieldToolDraft(source.id, store)).rejects.toThrow('missing');
    expect(await store.assessments.count()).toBe(1);
    expect(await store.assessments.get(source.id)).toEqual(source);
  });
});
