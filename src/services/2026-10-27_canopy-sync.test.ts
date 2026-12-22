// @vitest-environment node
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTraqDatabase, db, initializeSettings, type TraqDatabase } from '@/lib/db';
import { createEmptyAssessment } from '@/hooks/useAssessment';
import { CanopySyncEngine } from './2026-10-27_canopy-sync';
import { canonical, serializeAssessment, deserializeAssessment, MAX_DOCUMENT_BYTES,
  type CanopyTransport, type HubRow, type HubPage } from './2026-10-27_canopy-contract';
import { canopyLocalWrite, preserveEditorRecovery } from './2026-10-27_canopy-local-write';

const databases: TraqDatabase[] = [];
function device() { const value = createTraqDatabase('canopy-test-' + crypto.randomUUID()); databases.push(value); return value; }
function hub() {
  const rows: HubRow[] = [], history: HubRow[] = [];
  const transport: CanopyTransport = {
    list: vi.fn(async project => ({ records: structuredClone(rows.filter(row => row.project_id === project)), hasMore: false, nextAfterId: null })),
    put: vi.fn<CanopyTransport['put']>(async (project, tuple, revision, payload, deleted) => {
      let row = rows.find(item => item.project_id === project && item.source_app === tuple.source_app && item.source_namespace === tuple.source_namespace && item.source_record_id === tuple.source_record_id);
      if (row && canonical(row.payload) === canonical(payload) && row.deleted === deleted) return { status: 'unchanged', record: structuredClone(row) };
      if (row && row.revision !== revision) return { status: 'conflict', record: structuredClone(row) };
      if (!row) { row = { ...tuple, id: crypto.randomUUID(), project_id: project, kind: 'traq-assessment', revision: 0, payload, deleted, updated_at: '', updated_by: 'user-a' }; rows.push(row); }
      row.payload = structuredClone(payload); row.deleted = deleted; row.revision++;
      row.updated_at = new Date().toISOString(); history.push(structuredClone(row));
      return { status: 'applied', record: structuredClone(row) };
    }),
  };
  return { rows, history, transport };
}
const account = { endpoint: 'https://example.supabase.co', userId: 'user-a', projectId: 'project-a' };
function engine(store: TraqDatabase, transport: CanopyTransport, namespace = 'device-a') { return new CanopySyncEngine(store, account, transport, namespace); }
async function seed(store: TraqDatabase, complete = false) {
  const assessment = createEmptyAssessment();
  assessment.status = complete ? 'complete' : 'draft';
  assessment.notes = 'Synthetic inspection';
  assessment.treeSketch = 'data:image/png;base64,c2tldGNo';
  assessment.header.treeNo = 'Synthetic tree';
  assessment.crownAndBranches.pruningHistory.other = 'Retain all nested fields';
  Object.assign(assessment.header, { futureField: { unit: 'cm', value: 3 } });
  const media = [1, 2].map(index => ({ id: crypto.randomUUID(), assessmentId: assessment.id, type: 'photo' as const,
    filename: `synthetic-${index}.jpg`, mimeType: 'image/jpeg', caption: `Photo ${index}`, createdAt: new Date(), blob: new Blob([new Uint8Array([0, index, 255])]) }));
  assessment.mediaIds = media.map(item => item.id);
  await store.assessments.add(assessment); await store.media.bulkAdd(media);
  return { assessment, media };
}
afterEach(async () => { for (const store of databases.splice(0)) await store.delete(); });

describe('Canopy full TRAQ exchange', () => {
  it('round trips two devices in both directions with every field, both photos and unknown nested keys', async () => {
    const server = hub(), one = device(), two = device();
    const source = await seed(one);
    const a = engine(one, server.transport), b = engine(two, server.transport, 'device-b');
    await a.include([source.assessment.id]); await a.run('manual'); await b.run('manual');
    expect(await two.assessments.get(source.assessment.id)).toEqual(source.assessment);
    expect(await two.media.count()).toBe(2);
    const photo = await two.media.get(source.media[1].id);
    expect(new Uint8Array(await photo!.blob.arrayBuffer())).toEqual(new Uint8Array([0, 2, 255]));
    await two.assessments.update(source.assessment.id, { notes: 'Edited on device B' });
    await b.run('manual'); await a.run('manual');
    expect((await one.assessments.get(source.assessment.id))?.notes).toBe('Edited on device B');
    expect(server.rows).toHaveLength(1); expect(server.rows[0].revision).toBe(2);
    expect(await one.canopyHistory.count()).toBe(2);
    expect(server.history[0].payload.assessment.notes).toBe('Synthetic inspection');
  });
  it('canonicalizes object keys but preserves array order and future top-level payload fields', async () => {
    expect(canonical({ b: 2, a: [1, 2] })).toBe(canonical({ a: [1, 2], b: 2 }));
    expect(canonical([1, 2])).not.toBe(canonical([2, 1]));
    const server = hub(), one = device(), two = device();
    const source = await seed(one); const a = engine(one, server.transport), b = engine(two, server.transport);
    await a.include([source.assessment.id]); await a.run('manual');
    server.rows[0].payload.extension = { sourceFieldIds: ['first', 'second'] }; server.rows[0].revision++;
    await b.run('manual'); await two.assessments.update(source.assessment.id, { notes: 'An edit' }); await b.run('manual');
    expect(server.rows[0].payload.extension).toEqual({ sourceFieldIds: ['first', 'second'] });
  });
  it('keeps media metadata, blank draft values, and all nested source fields during decoding', async () => {
    const store = device(), source = await seed(store);
    const payload = await serializeAssessment(source.assessment, source.media);
    payload.media![0].futureCaption = { value: 'preserved' };
    const decoded = deserializeAssessment(payload);
    expect(decoded.assessment).toEqual(source.assessment);
    expect(decoded.media[0]).toHaveProperty('futureCaption', { value: 'preserved' });
  });
  it('converges after a lost acknowledgement without creating a duplicate', async () => {
    const server = hub(), store = device(), source = await seed(store);
    const realPut = server.transport.put;
    let lost = true;
    server.transport.put = async (...args) => { const result = await realPut(...args); if (lost) { lost = false; throw new Error('Reply lost'); } return result; };
    const sync = engine(store, server.transport); await sync.include([source.assessment.id]);
    await expect(sync.run('manual')).rejects.toThrow('need attention');
    expect(await store.canopyChanges.count()).toBe(1);
    await sync.run('manual'); expect(server.rows).toHaveLength(1); expect(server.rows[0].revision).toBe(1);
    expect(await store.canopyChanges.count()).toBe(0);
  });
  it('leaves an edit made during an upload dirty, acknowledging only the sent snapshot', async () => {
    const server = hub(), store = device(), source = await seed(store), realPut = server.transport.put;
    server.transport.put = async (...args) => { const result = await realPut(...args); await store.assessments.update(source.assessment.id, { notes: 'Newer while in flight' }); return result; };
    const sync = engine(store, server.transport); await sync.include([source.assessment.id]); await sync.run('manual');
    expect(server.rows[0].payload.assessment.notes).toBe('Synthetic inspection');
    expect((await store.canopyChanges.toArray())[0].local?.assessment.notes).toBe('Newer while in flight');
    expect((await store.canopyLinks.toArray())[0].baseline?.assessment.notes).toBe('Synthetic inspection');
    server.transport.put = realPut; await sync.run('manual');
    expect(server.rows[0].payload.assessment.notes).toBe('Newer while in flight');
  });
  it('stages concurrent changes as a conflict and never resolves them automatically', async () => {
    const server = hub(), store = device(), source = await seed(store), sync = engine(store, server.transport);
    await sync.include([source.assessment.id]); await sync.run('manual');
    await store.assessments.update(source.assessment.id, { notes: 'Local changed' });
    server.rows[0].payload.assessment.notes = 'Remote changed'; server.rows[0].revision++;
    await sync.run('auto');
    const [change] = await store.canopyChanges.toArray(); expect(change.direction).toBe('conflict');
    expect(server.rows[0].payload.assessment.notes).toBe('Remote changed');
    await sync.run('reviewed', [{ key: change.key, fingerprint: change.fingerprint, choice: 'local' }]);
    expect(server.rows[0].payload.assessment.notes).toBe('Local changed');
  });
  it('reviewed mode sends nothing until selected snapshots are approved', async () => {
    const server = hub(), store = device(), first = await seed(store), second = await seed(store), sync = engine(store, server.transport);
    await sync.include([first.assessment.id, second.assessment.id]); await sync.run('reviewed');
    expect(server.rows).toHaveLength(0);
    const [change] = await store.canopyChanges.toArray();
    await sync.run('reviewed', [{ key: change.key, fingerprint: change.fingerprint, choice: 'local' }]);
    expect(server.rows).toHaveLength(1); expect(await store.canopyChanges.count()).toBe(1);
  });
  it('expires review approval after local edits', async () => {
    const server = hub(), store = device(), source = await seed(store), sync = engine(store, server.transport);
    await sync.include([source.assessment.id]); await sync.run('reviewed');
    const [change] = await store.canopyChanges.toArray(); await store.assessments.update(source.assessment.id, { notes: 'Changed after preview' });
    await expect(sync.run('reviewed', [{ key: change.key, fingerprint: change.fingerprint, choice: 'local' }])).rejects.toThrow('Preview expired');
    expect(server.rows).toHaveLength(0);
  });
  it('expires review approval after a remote revision changes', async () => {
    const server = hub(), one = device(), two = device(), source = await seed(one);
    const a = engine(one, server.transport), b = engine(two, server.transport);
    await a.include([source.assessment.id]); await a.run('manual'); await b.run('reviewed');
    const [change] = await two.canopyChanges.toArray(); server.rows[0].payload.assessment.notes = 'New remote'; server.rows[0].revision++;
    await expect(b.run('reviewed', [{ key: change.key, fingerprint: change.fingerprint, choice: 'remote' }])).rejects.toThrow('Preview expired');
    expect(await two.assessments.count()).toBe(0);
  });
  it('does not overwrite completed assessments, even with an incoming approval', async () => {
    const server = hub(), store = device(), source = await seed(store, true), sync = engine(store, server.transport);
    await sync.include([source.assessment.id]); await sync.run('manual');
    server.rows[0].payload.assessment.notes = 'A proposed correction'; server.rows[0].revision++;
    await sync.run('auto'); const [change] = await store.canopyChanges.toArray();
    expect(change.reason).toContain('Completed');
    await expect(sync.run('reviewed', [{ key: change.key, fingerprint: change.fingerprint, choice: 'remote' }])).rejects.toThrow('need attention');
    expect(await store.assessments.get(source.assessment.id)).toEqual(source.assessment);
  });
  it('requires review to archive a remote tombstone and retains every local byte', async () => {
    const server = hub(), store = device(), source = await seed(store), sync = engine(store, server.transport);
    await sync.include([source.assessment.id]); await sync.run('manual');
    server.rows[0].deleted = true; server.rows[0].revision++;
    await sync.run('auto'); const [change] = await store.canopyChanges.toArray(); expect(change.direction).toBe('archive');
    await sync.run('reviewed', [{ key: change.key, fingerprint: change.fingerprint, choice: 'archive' }]);
    expect(await store.assessments.count()).toBe(1); expect(await store.media.count()).toBe(2);
    expect((await store.canopyLinks.toArray())[0].archived).toBe(true);
  });
  it('keeps oversized documents visibly pending and never truncates media', async () => {
    const server = hub(), store = device(), source = await seed(store);
    await store.assessments.update(source.assessment.id, { treeSketch: 'x'.repeat(MAX_DOCUMENT_BYTES) });
    const sync = engine(store, server.transport); await sync.include([source.assessment.id]); await sync.run('manual');
    expect(server.rows).toHaveLength(0);
    expect((await store.canopyChanges.toArray())[0].reason).toContain('8 MiB');
    expect((await store.assessments.get(source.assessment.id))?.treeSketch?.length).toBe(MAX_DOCUMENT_BYTES);
  });
  it('never adopts records already linked to another account/project', async () => {
    const server = hub(), store = device(), source = await seed(store), a = engine(store, server.transport);
    await a.include([source.assessment.id]);
    const b = new CanopySyncEngine(store, { ...account, userId: 'user-b', projectId: 'project-b' }, server.transport, 'device');
    await expect(b.include([source.assessment.id])).rejects.toThrow('another account');
    await b.run('auto'); expect(server.rows).toHaveLength(0);
  });
  it('invalidates in-flight callbacks on scope change and serializes concurrent passes', async () => {
    const server = hub(), store = device(), source = await seed(store);
    let finish!: (page: HubPage) => void;
    server.transport.list = vi.fn(() => new Promise<HubPage>(resolve => { finish = resolve; }));
    const sync = engine(store, server.transport); await sync.include([source.assessment.id]);
    const first = sync.run('manual'), second = sync.run('manual'); expect(first).toBe(second);
    sync.invalidate(); finish({ records: [], hasMore: false, nextAfterId: null }); await expect(first).rejects.toThrow('Connection changed');
    expect(server.transport.put).not.toHaveBeenCalled(); expect(await store.canopyChanges.count()).toBe(0);
  });
  it('preserves durable plans on permission/list failure and never treats absent remote rows as deletion', async () => {
    const server = hub(), store = device(), source = await seed(store), sync = engine(store, server.transport);
    await sync.include([source.assessment.id]); await sync.run('reviewed');
    server.transport.list = async () => { throw new Error('Permission denied'); };
    await expect(sync.run('manual')).rejects.toThrow('Permission denied');
    expect(await store.canopyChanges.count()).toBe(1);
    server.transport.list = async () => ({ records: [], hasMore: false, nextAfterId: null }); await sync.run('manual');
    server.rows.splice(0); await sync.run('manual');
    expect((await store.canopyChanges.toArray())[0].reason).toContain('not returned');
    expect(await store.assessments.count()).toBe(1);
  });
  it('retains complete local snapshots and outbox intent transactionally during normal local edits', async () => {
    await db.canopyLinks.clear(); await db.canopyHistory.clear(); await db.canopyMeta.clear(); await db.media.clear(); await db.assessments.clear();
    const source = await seed(db, true), server = hub(), sync = engine(db, server.transport);
    await sync.include([source.assessment.id]);
    await canopyLocalWrite(source.assessment.id, () => db.assessments.update(source.assessment.id, { notes: 'Local amendment' }));
    expect((await db.canopyHistory.toArray())[0].payload.assessment.notes).toBe('Synthetic inspection');
    expect((await db.canopyMeta.toArray())[0].id).toMatch(/^dirty:/);
    await expect(canopyLocalWrite(source.assessment.id, async () => { await db.assessments.update(source.assessment.id, { notes: 'Must roll back' }); throw new Error('Synthetic write failure'); })).rejects.toThrow('Synthetic write failure');
    expect((await db.assessments.get(source.assessment.id))?.notes).toBe('Local amendment');
    await canopyLocalWrite(source.assessment.id, () => preserveEditorRecovery({ ...source.assessment, notes: 'Unsaved editor version' }));
    const recovery = (await db.canopyHistory.where('scope').equals('editor-recovery').toArray())[0];
    expect(recovery.payload.assessment.notes).toBe('Unsaved editor version');
    expect(recovery.payload.media).toHaveLength(2);
    expect((await db.assessments.get(source.assessment.id))?.notes).toBe('Local amendment');
    await db.canopyLinks.clear(); await db.canopyHistory.clear(); await db.canopyMeta.clear(); await db.media.clear(); await db.assessments.clear();
  });
  it('rejects a selected incoming revision changed while an earlier upload in the same batch awaits', async () => {
    const server = hub(), local = device(), remoteDevice = device();
    const localSource = await seed(local), remoteSource = await seed(remoteDevice);
    const payload = await serializeAssessment(remoteSource.assessment, remoteSource.media);
    await server.transport.put(account.projectId, { source_app: 'traq', source_namespace: 'remote-device', source_record_id: remoteSource.assessment.id }, 0, payload, false);
    const sync = engine(local, server.transport); await sync.include([localSource.assessment.id]); await sync.run('reviewed');
    const selections = (await local.canopyChanges.toArray()).map(change => ({ key: change.key, fingerprint: change.fingerprint, choice: change.direction === 'outgoing' ? 'local' as const : 'remote' as const }));
    const realPut = server.transport.put;
    server.transport.put = async (...args) => {
      const result = await realPut(...args);
      const incoming = server.rows.find(row => row.source_record_id === remoteSource.assessment.id)!;
      incoming.payload.assessment.notes = 'Changed during earlier batch upload'; incoming.revision++;
      return result;
    };
    await expect(sync.run('reviewed', selections)).rejects.toThrow('need attention');
    expect(await local.assessments.get(remoteSource.assessment.id)).toBeUndefined();
    expect((await local.canopyChanges.toArray())[0].error).toContain('changed after preview');
  });
  it('never rewinds a newer same-scope baseline when another window receives a delayed acknowledgment', async () => {
    const server = hub(), store = device(), source = await seed(store), realPut = server.transport.put;
    let release!: () => void, started!: () => void;
    const waiting = new Promise<void>(resolve => { started = resolve; });
    const a = engine(store, { ...server.transport, put: async (...args) => {
      const reply = await realPut(...args); started(); await new Promise<void>(resolve => { release = resolve; }); return reply;
    } });
    const b = engine(store, server.transport);
    await a.include([source.assessment.id]); const old = a.run('manual'); await waiting;
    await b.run('manual'); await store.assessments.update(source.assessment.id, { notes: 'New revision from another window' }); await b.run('manual');
    release(); await old;
    expect((await store.canopyLinks.toArray())[0].remoteRevision).toBe(2);
    expect((await store.canopyLinks.toArray())[0].baseline?.assessment.notes).toBe('New revision from another window');
  });
  it('initializes default settings atomically when the theme and Settings page mount together', async () => {
    await db.settings.clear();
    const values = await Promise.all([initializeSettings(), initializeSettings(), initializeSettings()]);
    expect(values.every(value => value.id === 'default')).toBe(true); expect(await db.settings.count()).toBe(1);
    await db.settings.clear();
  });
  it('continues a short payload-bounded page when hasMore is true', async () => {
    const server = hub(), source = device(), destination = device();
    for (const item of [await seed(source), await seed(source)]) {
      await server.transport.put(account.projectId, { source_app: 'traq', source_namespace: 'source', source_record_id: item.assessment.id }, 0, await serializeAssessment(item.assessment, item.media), false);
    }
    server.transport.list = vi.fn(async (_project, after) => after === null
      ? { records: [structuredClone(server.rows[0])], hasMore: true, nextAfterId: server.rows[0].id }
      : { records: [structuredClone(server.rows[1])], hasMore: false, nextAfterId: null });
    await engine(destination, server.transport).run('reviewed');
    expect(server.transport.list).toHaveBeenCalledTimes(2);
    expect(server.transport.list).toHaveBeenNthCalledWith(2, account.projectId, server.rows[0].id);
    expect(await destination.canopyChanges.count()).toBe(2);
    expect(await destination.assessments.count()).toBe(0);
  });
  it('preserves the prior durable plan and applies nothing when a later short page fails', async () => {
    const server = hub(), source = device(), destination = device(), item = await seed(source);
    await server.transport.put(account.projectId, { source_app: 'traq', source_namespace: 'source', source_record_id: item.assessment.id }, 0, await serializeAssessment(item.assessment, item.media), false);
    const sync = engine(destination, server.transport); await sync.run('reviewed');
    const previous = await destination.canopyChanges.toArray();
    server.transport.list = async (_project, after) => {
      if (after) throw new Error('Synthetic later-page read failure');
      return { records: [structuredClone(server.rows[0])], hasMore: true, nextAfterId: server.rows[0].id };
    };
    await expect(sync.run('manual')).rejects.toThrow('later-page read failure');
    expect(await destination.assessments.count()).toBe(0);
    expect(await destination.canopyLinks.count()).toBe(0);
    expect(await destination.canopyChanges.toArray()).toEqual(previous);
  });
  it('rejects empty-progress, invalid continuation, final-page cursors and the old array response without applying', async () => {
    const server = hub(), source = device(), item = await seed(source);
    await server.transport.put(account.projectId, { source_app: 'traq', source_namespace: 'source', source_record_id: item.assessment.id }, 0, await serializeAssessment(item.assessment, item.media), false);
    const invalid: unknown[] = [
      { records: [], hasMore: true, nextAfterId: 'not-progress' },
      { records: [server.rows[0]], hasMore: true, nextAfterId: 'not-the-last-id' },
      { records: [server.rows[0]], hasMore: false, nextAfterId: server.rows[0].id },
      [],
    ];
    for (const page of invalid) {
      const destination = device();
      await expect(engine(destination, { ...server.transport, list: async () => page as HubPage }).run('manual')).rejects.toThrow();
      expect(await destination.assessments.count()).toBe(0);
      expect(await destination.canopyChanges.count()).toBe(0);
      expect(await destination.canopyLinks.count()).toBe(0);
    }
  });
});
