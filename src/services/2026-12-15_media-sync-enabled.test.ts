/**
 * Unit/mocked media sync tests with NEXT_PUBLIC_CLOUD_MEDIA_SYNC_ENABLED='true'.
 * Covers upload (create/update), retry on storage/table failures, and delete cleanup.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { MediaAttachment } from '@/types/traq';

type RecordedMediaCall = {
  kind: 'table' | 'storage';
  target: string;
  method: string;
  args: unknown[];
};

const calls: RecordedMediaCall[] = [];
const mockState = {
  uploadError: null as { message: string } | null,
  insertError: null as { message: string } | null,
  updateError: null as { message: string } | null,
  removeError: null as { message: string } | null,
  deleteError: null as { message: string } | null,
  existingMediaRow: { storage_path: 'user-1/assess-1/media-1-trunk.jpg' } as {
    storage_path: string;
  } | null,
};

function makeClient() {
  return {
    auth: { getSession: async () => ({ data: { session: { user: { id: USER_ID } } }, error: null }) },
    from: (table: string) => ({
      insert: (data: unknown) => {
        calls.push({ kind: 'table', target: table, method: 'insert', args: [data] });
        return Promise.resolve({ error: mockState.insertError });
      },
      update: (data: unknown) => ({
        eq: (col: string, val: unknown) => {
          calls.push({ kind: 'table', target: table, method: 'update', args: [data, col, val] });
          return Promise.resolve({ error: mockState.updateError });
        },
      }),
      select: (cols: string) => ({
        eq: (col: string, val: unknown) => ({
          single: () => {
            calls.push({ kind: 'table', target: table, method: 'select', args: [cols, col, val] });
            return Promise.resolve({ data: mockState.existingMediaRow, error: null });
          },
        }),
      }),
      delete: () => ({
        eq: (col: string, val: unknown) => {
          calls.push({ kind: 'table', target: table, method: 'delete', args: [col, val] });
          return Promise.resolve({ error: mockState.deleteError });
        },
      }),
    }),
    storage: {
      from: (bucket: string) => ({
        upload: (path: string, blob: unknown, opts: unknown) => {
          calls.push({ kind: 'storage', target: bucket, method: 'upload', args: [path, blob, opts] });
          return Promise.resolve({ error: mockState.uploadError });
        },
        remove: (paths: string[]) => {
          calls.push({ kind: 'storage', target: bucket, method: 'remove', args: [paths] });
          return Promise.resolve({ error: mockState.removeError });
        },
      }),
    },
  };
}

const getSupabaseClient = vi.hoisted(() => vi.fn());
vi.mock('@/lib/supabase/client', () => ({ getSupabaseClient }));
vi.mock('./mirrorService', () => ({ mirrorAssessment: vi.fn().mockResolvedValue(undefined) }));

function syntheticMedia(id = 'media-1'): MediaAttachment {
  return {
    id,
    assessmentId: 'assess-1',
    type: 'photo',
    filename: 'trunk.jpg',
    mimeType: 'image/jpeg',
    blob: new Blob([new Uint8Array([10, 20, 30])], { type: 'image/jpeg' }),
    caption: 'Bark crack',
    createdAt: new Date('2026-12-15T10:00:00.000Z'),
    location: { latitude: 38.5, longitude: -121.4 },
  };
}

const USER_ID = 'user-1';

describe('media sync when NEXT_PUBLIC_CLOUD_MEDIA_SYNC_ENABLED=true', () => {
  beforeEach(() => {
    localStorage.clear();
    calls.length = 0;
    mockState.uploadError = null;
    mockState.insertError = null;
    mockState.updateError = null;
    mockState.removeError = null;
    mockState.deleteError = null;
    mockState.existingMediaRow = { storage_path: 'user-1/assess-1/media-1-trunk.jpg' };
    getSupabaseClient.mockReset().mockImplementation(makeClient);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it('queues and uploads media on create, then updates metadata on update', async () => {
    vi.stubEnv('NEXT_PUBLIC_CLOUD_MEDIA_SYNC_ENABLED', 'true');
    vi.resetModules();
    const { CLOUD_MEDIA_SYNC_ENABLED, queueMediaSync, processQueue, getSyncQueue } = await import(
      './syncService'
    );

    expect(CLOUD_MEDIA_SYNC_ENABLED).toBe(true);

    const media = syntheticMedia('media-1');
    expect(queueMediaSync(media, 'create')).toBe(true);
    expect(getSyncQueue()).toHaveLength(1);

    const createRes = await processQueue(USER_ID, null);
    expect(createRes).toEqual({ success: 1, failed: 0, errors: [] });
    expect(getSyncQueue()).toHaveLength(0);
    expect(calls[0]).toMatchObject({
      kind: 'storage',
      target: 'assessments',
      method: 'upload',
      args: ['user-1/assess-1/media-1-trunk.jpg', media.blob, { contentType: 'image/jpeg', upsert: true }],
    });
    expect(calls[1]).toMatchObject({
      kind: 'table',
      target: 'media_attachments',
      method: 'insert',
    });

    calls.length = 0;
    expect(queueMediaSync({ ...media, caption: 'Updated caption' }, 'update')).toBe(true);
    const updateRes = await processQueue(USER_ID, null);
    expect(updateRes).toEqual({ success: 1, failed: 0, errors: [] });
    expect(calls.some((c) => c.target === 'media_attachments' && c.method === 'update')).toBe(true);
  });

  it('keeps queue item and increments retryCount when storage upload fails, then succeeds on retry', async () => {
    vi.stubEnv('NEXT_PUBLIC_CLOUD_MEDIA_SYNC_ENABLED', 'true');
    vi.resetModules();
    const { queueMediaSync, processQueue, getSyncQueue } = await import('./syncService');

    mockState.uploadError = { message: 'bucket unavailable' };
    queueMediaSync(syntheticMedia('media-retry'), 'create');

    const failRes = await processQueue(USER_ID, null);
    expect(failRes.success).toBe(0);
    expect(failRes.failed).toBe(1);
    expect(failRes.errors[0]).toContain('bucket unavailable');
    expect(calls.some((c) => c.target === 'media_attachments')).toBe(false);

    const queued = getSyncQueue();
    expect(queued).toHaveLength(1);
    expect(queued[0].retryCount).toBe(1);
    expect(queued[0].error).toBe('bucket unavailable');

    // Retry succeeds once storage recovers
    mockState.uploadError = null;
    const retryRes = await processQueue(USER_ID, null);
    expect(retryRes).toEqual({ success: 1, failed: 0, errors: [] });
    expect(getSyncQueue()).toHaveLength(0);
  });

  it('deletes storage object and row on delete, and retries if storage remove fails', async () => {
    vi.stubEnv('NEXT_PUBLIC_CLOUD_MEDIA_SYNC_ENABLED', 'true');
    vi.resetModules();
    const { queueMediaSync, processQueue, getSyncQueue } = await import('./syncService');

    mockState.removeError = { message: 'storage remove denied' };
    queueMediaSync(syntheticMedia('media-del'), 'delete');

    const failRes = await processQueue(USER_ID, null);
    expect(failRes.failed).toBe(1);
    expect(failRes.errors[0]).toContain('storage remove denied');
    expect(calls.some((c) => c.target === 'media_attachments' && c.method === 'delete')).toBe(false);
    expect(getSyncQueue()).toHaveLength(1);

    calls.length = 0;
    mockState.removeError = null;
    const retryRes = await processQueue(USER_ID, null);
    expect(retryRes).toEqual({ success: 1, failed: 0, errors: [] });
    expect(calls.some((c) => c.kind === 'storage' && c.method === 'remove')).toBe(true);
    expect(calls.some((c) => c.target === 'media_attachments' && c.method === 'delete')).toBe(true);
    expect(getSyncQueue()).toHaveLength(0);
  });
});
