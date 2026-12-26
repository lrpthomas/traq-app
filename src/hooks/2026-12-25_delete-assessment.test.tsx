/**
 * Deleting an assessment on this device must also stop its upload.
 * Real hook, provider, queue and IndexedDB; the cloud client is mocked.
 * Synthetic data only.
 */
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';

const cloud = vi.hoisted(() => ({
  calls: [] as Array<{ table: string; method: string; id: string }>,
  duringUpsert: null as null | ((id: string) => Promise<void>),
  childError: null as { message: string } | null,
}));
const mirrorAssessment = vi.hoisted(() => vi.fn());

vi.mock('@/services/mirrorService', () => ({ mirrorAssessment }));
vi.mock('@/lib/supabase/client', () => ({
  getSupabaseClient: () => ({
    auth: { getSession: async () => ({ data: { session: { user: { id: ACCOUNT } } }, error: null }) },
    from: (table: string) => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }),
      upsert: async (row: { id: string }) => {
        cloud.calls.push({ table, method: 'upsert', id: row.id });
        await cloud.duringUpsert?.(row.id);
        return { error: null };
      },
      insert: async () => ({ error: null }),
      update: () => ({ eq: async () => ({ error: null }) }),
      delete: () => ({
        eq: async (_column: string, id: string) => {
          cloud.calls.push({ table, method: 'delete', id });
          return { error: table === 'assessments' ? null : cloud.childError };
        },
      }),
    }),
  }),
}));
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ isAuthenticated: false, user: null }) }));
vi.mock('@/hooks/useTeam', () => ({ useTeam: () => ({ currentTeam: null }) }));

import { db } from '@/lib/db';
import { SyncProvider } from '@/contexts/SyncContext';
import { getSyncQueue, processQueue, queueAssessmentSync } from '@/services/syncService';
import { createEmptyAssessment, useAssessments } from './useAssessment';

const ACCOUNT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const parentCalls = (id: string) =>
  cloud.calls.filter((c) => c.table === 'assessments' && c.id === id).map((c) => c.method);

async function savedAndQueued(operation: 'create' | 'update') {
  const assessment = createEmptyAssessment();
  await db.assessments.put(assessment);
  queueAssessmentSync(assessment, operation);
  return assessment.id;
}

function renderList() {
  const { result } = renderHook(() => useAssessments(), { wrapper: SyncProvider });
  return (id: string) => act(async () => { await result.current.deleteAssessment(id); });
}

beforeEach(async () => {
  localStorage.clear();
  cloud.calls.length = 0;
  cloud.duringUpsert = null;
  cloud.childError = null;
  mirrorAssessment.mockReset().mockResolvedValue(undefined);
  await db.open();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await db.delete();
});

describe('deleting an assessment that has not finished uploading', () => {
  it.each(['create', 'update'] as const)('a waiting %s is never sent', async (operation) => {
    const id = await savedAndQueued(operation);
    await renderList()(id);

    await processQueue(ACCOUNT, null);

    expect(cloud.calls).toEqual([]);
    expect(mirrorAssessment).not.toHaveBeenCalled();
    expect(getSyncQueue()).toEqual([]);
  });

  it('deleted while an earlier record uploads, it is skipped', async () => {
    const first = await savedAndQueued('create');
    const second = await savedAndQueued('create');
    const deleteAssessment = renderList();
    cloud.duringUpsert = async (id) => { if (id === first) await deleteAssessment(second); };

    await processQueue(ACCOUNT, null);

    expect(parentCalls(first)).toEqual(['upsert']);
    expect(parentCalls(second)).toEqual([]);
  });

  it('deleted during its own first upload, the uploaded copy is removed and never mirrored', async () => {
    const id = await savedAndQueued('create');
    const deleteAssessment = renderList();
    cloud.duringUpsert = async () => { await deleteAssessment(id); };

    await processQueue(ACCOUNT, null);
    await processQueue(ACCOUNT, null);

    expect(parentCalls(id)).toEqual(['upsert', 'delete']);
    expect(mirrorAssessment).not.toHaveBeenCalled();
    expect(getSyncQueue()).toEqual([]);
  });

  it('deleted after a first upload failed part way, the partial copy is removed', async () => {
    const id = await savedAndQueued('create');
    cloud.childError = { message: 'connection reset' };
    expect((await processQueue(ACCOUNT, null)).failed).toBe(1);
    cloud.childError = null;

    await renderList()(id);
    await processQueue(ACCOUNT, null);

    expect(parentCalls(id)).toEqual(['upsert', 'delete']);
    expect(getSyncQueue()).toEqual([]);
  });
});

it('keeps the upload when the local delete fails', async () => {
  const id = await savedAndQueued('create');
  const { result } = renderHook(() => useAssessments(), { wrapper: SyncProvider });
  vi.spyOn(db.assessments, 'delete').mockRejectedValue(new Error('storage unavailable'));

  await act(async () => {
    await expect(result.current.deleteAssessment(id)).rejects.toThrow('storage unavailable');
  });

  expect(getSyncQueue()).toHaveLength(1);
});

it('leaves the cloud copy of an assessment that already finished uploading', async () => {
  const id = await savedAndQueued('create');
  await processQueue(ACCOUNT, null);
  await renderList()(id);
  await processQueue(ACCOUNT, null);
  expect(parentCalls(id)).toEqual(['upsert']);
});
