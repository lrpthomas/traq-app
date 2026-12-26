/**
 * Release boundary (offline-first v1): cloud media sync is deferred.
 * - queueMediaSync never enqueues while CLOUD_MEDIA_SYNC_ENABLED is false
 * - processQueue runs assessments only; persisted media entry values are retained
 * - no Supabase storage / media_attachments access; pendingCount excludes media
 * - local IndexedDB media is never touched by the sync layer
 * Synthetic data only; Supabase client and CanopyGIS mirror are mocked.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { MediaAttachment } from '@/types/traq';

// ── Recording Supabase mock (tables + storage) ──────────────────────────────

type RecordedCall = { kind: 'table' | 'storage'; target: string; method: string };

const calls: RecordedCall[] = [];
let upsertError: { message: string } | null = null;

function makeClient() {
  const rec = (target: string, method: string, kind: RecordedCall['kind'] = 'table') => {
    calls.push({ kind, target, method });
  };
  const ok = () => Promise.resolve({ data: null, error: null });
  return {
    auth: { getSession: async () => ({ data: { session: { user: { id: USER_ID } } }, error: null }) },
    from: (table: string) => ({
      upsert: () => {
        rec(table, 'upsert');
        return Promise.resolve({ error: table === 'assessments' ? upsertError : null });
      },
      insert: () => { rec(table, 'insert'); return ok(); },
      delete: () => ({ eq: () => { rec(table, 'delete'); return ok(); } }),
      update: () => ({ eq: () => { rec(table, 'update'); return ok(); } }),
      select: () => ({ eq: () => ({
        single: () => { rec(table, 'select'); return ok(); },
        maybeSingle: ok, // owner lookup
      }) }),
    }),
    storage: {
      from: (bucket: string) => ({
        upload: () => { rec(bucket, 'upload', 'storage'); return ok(); },
        remove: () => { rec(bucket, 'remove', 'storage'); return ok(); },
      }),
    },
  };
}

const getSupabaseClient = vi.hoisted(() => vi.fn());
vi.mock('@/lib/supabase/client', () => ({ getSupabaseClient }));

const mirrorAssessment = vi.hoisted(() => vi.fn());
vi.mock('./mirrorService', () => ({ mirrorAssessment }));

import {
  CLOUD_MEDIA_SYNC_ENABLED,
  getSyncQueue,
  getSyncState,
  processQueue,
  queueAssessmentSync,
  queueMediaSync,
} from './syncService';
import { createEmptyAssessment } from '@/hooks/useAssessment';
import { db } from '@/lib/db';

// ── Fixtures ────────────────────────────────────────────────────────────────

const USER_ID = '55555555-5555-4555-8555-555555555555';
const SYNC_QUEUE_KEY = 'traq-sync-queue'; // mirrors syncService storage key
const LAST_SYNC_KEY = 'traq-last-sync';

// Media entries as an earlier build persisted them (blob JSON-serialized to {}).
// createdAt deliberately has no milliseconds: a Date round-trip would rewrite it.
const LEGACY_MEDIA_QUEUE = [
  {
    id: 'q-media-create',
    operation: 'create',
    entityType: 'media',
    entityId: 'media-1',
    entityData: {
      id: 'media-1',
      assessmentId: 'assessment-legacy',
      type: 'photo',
      filename: 'trunk.jpg',
      mimeType: 'image/jpeg',
      blob: {},
      caption: 'synthetic',
      createdAt: '2025-03-01T08:00:00Z',
    },
    createdAt: '2025-03-01T08:00:00Z',
    retryCount: 0,
  },
  {
    id: 'q-media-delete',
    operation: 'delete',
    entityType: 'media',
    entityId: 'media-2',
    createdAt: '2025-03-02T09:30:00Z',
    retryCount: 2,
    error: 'legacy failure',
  },
];
const LEGACY_RAW = JSON.stringify(LEGACY_MEDIA_QUEUE);

function syntheticMedia(id = 'media-new'): MediaAttachment {
  return {
    id,
    assessmentId: 'assessment-local',
    type: 'photo',
    filename: 'crown.jpg',
    mimeType: 'image/jpeg',
    blob: new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'image/jpeg' }),
    caption: 'synthetic',
    createdAt: new Date('2026-10-20T12:00:00.000Z'),
  };
}

function freshAssessment() {
  const a = createEmptyAssessment();
  a.header.client = 'Boundary Test Client';
  return a;
}

const storedRaw = () => localStorage.getItem(SYNC_QUEUE_KEY);
const mediaTouches = () =>
  calls.filter((c) => c.kind === 'storage' || c.target === 'media_attachments');

function spyOnMediaTable() {
  return [
    vi.spyOn(db.media, 'add'),
    vi.spyOn(db.media, 'put'),
    vi.spyOn(db.media, 'update'),
    vi.spyOn(db.media, 'delete'),
    vi.spyOn(db.media, 'bulkDelete'),
    vi.spyOn(db.media, 'clear'),
  ];
}

function expectLocalMediaUntouched(spies: ReturnType<typeof spyOnMediaTable>) {
  for (const spy of spies) expect(spy).not.toHaveBeenCalled();
}

beforeEach(() => {
  localStorage.clear();
  calls.length = 0;
  upsertError = null;
  getSupabaseClient.mockReset();
  getSupabaseClient.mockImplementation(makeClient);
  mirrorAssessment.mockReset();
  mirrorAssessment.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

// ── Tests ───────────────────────────────────────────────────────────────────

describe('release flag', () => {
  it('cloud media sync defaults to off when NEXT_PUBLIC_CLOUD_MEDIA_SYNC_ENABLED is unset or false', async () => {
    expect(CLOUD_MEDIA_SYNC_ENABLED).toBe(false);

    vi.stubEnv('NEXT_PUBLIC_CLOUD_MEDIA_SYNC_ENABLED', 'false');
    vi.resetModules();
    const disabledMod = await import('./syncService');
    expect(disabledMod.CLOUD_MEDIA_SYNC_ENABLED).toBe(false);
  });

  it('enables cloud media sync when NEXT_PUBLIC_CLOUD_MEDIA_SYNC_ENABLED is "true"', async () => {
    vi.stubEnv('NEXT_PUBLIC_CLOUD_MEDIA_SYNC_ENABLED', 'true');
    vi.resetModules();
    const enabledMod = await import('./syncService');
    expect(enabledMod.CLOUD_MEDIA_SYNC_ENABLED).toBe(true);

    vi.unstubAllEnvs();
    vi.resetModules();
    const resetMod = await import('./syncService');
    expect(resetMod.CLOUD_MEDIA_SYNC_ENABLED).toBe(false);
  });
});

describe('queueMediaSync while disabled', () => {
  it.each(['create', 'update', 'delete'] as const)(
    '%s is not queued and returns false',
    (operation) => {
      const spies = spyOnMediaTable();
      const media = syntheticMedia();

      expect(queueMediaSync(media, operation)).toBe(false);

      expect(storedRaw()).toBeNull();
      expect(getSyncQueue()).toEqual([]);
      expect(getSyncState().pendingCount).toBe(0);
      expect(media.blob.size).toBe(4);
      expect(getSupabaseClient).not.toHaveBeenCalled();
      expectLocalMediaUntouched(spies);
    },
  );

  it('does not merge into or rewrite persisted legacy media entries', () => {
    localStorage.setItem(SYNC_QUEUE_KEY, LEGACY_RAW);

    // Same entityId as the legacy create: an enabled build would cancel it.
    expect(queueMediaSync(syntheticMedia('media-1'), 'delete')).toBe(false);
    expect(queueMediaSync(syntheticMedia('media-2'), 'update')).toBe(false);

    expect(storedRaw()).toBe(LEGACY_RAW);
  });
});

describe('processQueue with deferred media', () => {
  it('media-only queue: no Supabase client, no writes, queue byte-for-byte', async () => {
    localStorage.setItem(SYNC_QUEUE_KEY, LEGACY_RAW);
    const spies = spyOnMediaTable();
    const onProgress = vi.fn();

    const result = await processQueue(USER_ID, null, onProgress);

    expect(result).toEqual({ success: 0, failed: 0, errors: [] });
    expect(getSupabaseClient).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
    expect(onProgress).not.toHaveBeenCalled();
    expect(storedRaw()).toBe(LEGACY_RAW);
    expect(localStorage.getItem(LAST_SYNC_KEY)).toBeNull();
    expectLocalMediaUntouched(spies);
  });

  it('mixed queue: syncs and mirrors only the assessment; media entries survive unchanged', async () => {
    localStorage.setItem(SYNC_QUEUE_KEY, LEGACY_RAW);
    const assessment = freshAssessment();
    queueAssessmentSync(assessment, 'create');
    expect(getSyncQueue()).toHaveLength(3);
    const spies = spyOnMediaTable();
    const onProgress = vi.fn();

    const result = await processQueue(USER_ID, null, onProgress);

    expect(result).toEqual({ success: 1, failed: 0, errors: [] });
    expect(calls.some((c) => c.target === 'assessments' && c.method === 'upsert')).toBe(true);
    expect(mediaTouches()).toEqual([]);
    expect(mirrorAssessment).toHaveBeenCalledTimes(1);
    expect(mirrorAssessment.mock.calls[0][0]).toMatchObject({ id: assessment.id });
    expect(onProgress).toHaveBeenCalledTimes(1);
    expect(onProgress).toHaveBeenCalledWith(1, 1);
    expect(storedRaw()).toBe(LEGACY_RAW);
    expect(localStorage.getItem(LAST_SYNC_KEY)).not.toBeNull();
    expectLocalMediaUntouched(spies);
  });

  it('failing assessment keeps retry semantics; media entries untouched', async () => {
    localStorage.setItem(SYNC_QUEUE_KEY, LEGACY_RAW);
    upsertError = { message: 'connection reset' };
    queueAssessmentSync(freshAssessment(), 'create');

    const result = await processQueue(USER_ID, null);

    expect(result.success).toBe(0);
    expect(result.failed).toBe(1);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toMatch(/^assessment /);
    const stored = JSON.parse(storedRaw() ?? '[]') as Array<Record<string, unknown>>;
    expect(stored).toHaveLength(3);
    expect(JSON.stringify(stored.slice(0, 2))).toBe(LEGACY_RAW);
    expect(stored[2]).toMatchObject({
      entityType: 'assessment',
      retryCount: 1,
      error: 'connection reset',
    });
    expect(mediaTouches()).toEqual([]);
    expect(mirrorAssessment).not.toHaveBeenCalled();
  });
});

describe('getSyncState().pendingCount', () => {
  it('excludes deferred media and counts runnable assessments', () => {
    localStorage.setItem(SYNC_QUEUE_KEY, LEGACY_RAW);
    expect(getSyncState().pendingCount).toBe(0);

    queueAssessmentSync(freshAssessment(), 'update');

    expect(getSyncState().pendingCount).toBe(1);
    expect(getSyncQueue()).toHaveLength(3); // media retained, just not counted
  });
});
