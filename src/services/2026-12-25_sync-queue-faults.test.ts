/**
 * Upload queue faults: what happens to the queue while an upload is running.
 * Synthetic data only; the Supabase client and CanopyGIS mirror are mocked.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

type RecordedCall = { table: string; method: string; data: unknown };

const calls: RecordedCall[] = [];
/** Runs inside a parent-row upsert, i.e. while that upload is in flight. */
let duringUpsert: ((row: { id: string }) => void) | null = null;
let childDeleteError: { message: string } | null = null;
let signedInAs: string | null = null;

function makeClient() {
  const record = (table: string, method: string, data: unknown) => calls.push({ table, method, data });
  return {
    auth: {
      getSession: async () => ({
        data: { session: signedInAs ? { user: { id: signedInAs } } : null }, error: null,
      }),
    },
    from: (table: string) => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }),
      upsert: async (row: { id: string }) => {
        record(table, 'upsert', row);
        duringUpsert?.(row);
        return { error: null };
      },
      insert: async (rows: unknown) => { record(table, 'insert', rows); return { error: null }; },
      update: (row: unknown) => ({
        eq: async () => { record(table, 'update', row); return { error: null }; },
      }),
      delete: () => ({
        eq: async (_column: string, id: string) => {
          record(table, 'delete', id);
          return { error: table === 'assessments' ? null : childDeleteError };
        },
      }),
    }),
  };
}

vi.mock('@/lib/supabase/client', () => ({ getSupabaseClient: () => makeClient() }));
const mirrorAssessment = vi.hoisted(() => vi.fn());
vi.mock('./mirrorService', () => ({ mirrorAssessment }));

import { cancelAssessmentSync, getSyncQueue, getSyncState, processQueue, queueAssessmentSync } from './syncService';
import { createEmptyAssessment } from '@/hooks/useAssessment';
import type { Assessment } from '@/types/traq';

const ACCOUNT_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ACCOUNT_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

function syntheticAssessment(notes: string): Assessment {
  return { ...createEmptyAssessment(), notes };
}

function uploadAs(account: string) {
  signedInAs = account;
  return processQueue(account, null);
}

const uploads = () =>
  calls.filter((c) => c.table === 'assessments' && c.method === 'upsert')
    .map((c) => c.data as { id: string; notes: string | null; user_id: string });

beforeEach(() => {
  localStorage.clear();
  calls.length = 0;
  duringUpsert = null;
  childDeleteError = null;
  mirrorAssessment.mockReset().mockResolvedValue(undefined);
});

describe('edits made while the first upload is running', () => {
  it('stay queued and reach the cloud on the next upload', async () => {
    const first = syntheticAssessment('first version');
    queueAssessmentSync(first, 'create');
    duringUpsert = () => {
      duringUpsert = null;
      queueAssessmentSync({ ...first, notes: 'edited during upload' }, 'update');
    };

    await uploadAs(ACCOUNT_A);
    expect(getSyncQueue()).toHaveLength(1);

    await uploadAs(ACCOUNT_A);
    expect(uploads().map((row) => row.notes)).toEqual(['first version', 'edited during upload']);
    expect(getSyncQueue()).toHaveLength(0);
  });

  it('made to a record still waiting its turn are uploaded, not the older copy', async () => {
    const first = syntheticAssessment('first record');
    const second = syntheticAssessment('second record, old');
    queueAssessmentSync(first, 'create');
    queueAssessmentSync(second, 'create');
    duringUpsert = () => {
      duringUpsert = null;
      queueAssessmentSync({ ...second, notes: 'second record, new' }, 'update');
    };

    await uploadAs(ACCOUNT_A);

    expect(uploads().map((row) => row.notes)).toEqual(['first record', 'second record, new']);
    expect(getSyncQueue()).toHaveLength(0);
  });
});

describe('unsent work belongs to the account that made it', () => {
  it('is not uploaded by the next account, and uploads when its own account returns', async () => {
    const work = syntheticAssessment('made by A');
    queueAssessmentSync(work, 'create', ACCOUNT_A);

    expect(await uploadAs(ACCOUNT_B)).toEqual({ success: 0, failed: 0, errors: [] });
    expect(calls).toEqual([]);
    expect(mirrorAssessment).not.toHaveBeenCalled();
    expect(getSyncState(ACCOUNT_B).pendingCount).toBe(0);
    expect(getSyncState(ACCOUNT_A).pendingCount).toBe(1);

    await uploadAs(ACCOUNT_A);
    expect(uploads()).toEqual([expect.objectContaining({ id: work.id, user_id: ACCOUNT_A })]);
    expect(getSyncQueue()).toEqual([]);
  });

  it('stays with its account when another account edits it on the same device', async () => {
    const work = syntheticAssessment('made by A');
    queueAssessmentSync(work, 'create', ACCOUNT_A);
    queueAssessmentSync({ ...work, notes: 'edited under B' }, 'update', ACCOUNT_B);

    await uploadAs(ACCOUNT_B);
    expect(calls).toEqual([]);

    await uploadAs(ACCOUNT_A);
    expect(uploads()).toEqual([expect.objectContaining({ notes: 'edited under B', user_id: ACCOUNT_A })]);
  });

  it('still belongs to its account when edited signed out after an earlier upload', async () => {
    const work = syntheticAssessment('made by A');
    queueAssessmentSync(work, 'create', ACCOUNT_A);
    await uploadAs(ACCOUNT_A);
    calls.length = 0;
    queueAssessmentSync({ ...work, notes: 'edited signed out' }, 'update', null);

    await uploadAs(ACCOUNT_B);
    expect(calls).toEqual([]);

    await uploadAs(ACCOUNT_A);
    expect(uploads()).toEqual([expect.objectContaining({ notes: 'edited signed out', user_id: ACCOUNT_A })]);
  });

  it('a cloud delete also waits for the account that uploaded', async () => {
    const work = syntheticAssessment('made by A');
    queueAssessmentSync(work, 'create', ACCOUNT_A);
    childDeleteError = { message: 'connection reset' };
    await uploadAs(ACCOUNT_A);
    calls.length = 0;
    cancelAssessmentSync(work.id);

    await uploadAs(ACCOUNT_B);
    expect(calls).toEqual([]);

    await uploadAs(ACCOUNT_A);
    expect(calls).toEqual([{ table: 'assessments', method: 'delete', data: work.id }]);
  });
});

describe('work made while signed out', () => {
  it('uploads under the first account to sign in, and stays with it if that upload fails', async () => {
    const work = syntheticAssessment('made signed out');
    queueAssessmentSync(work, 'create');
    childDeleteError = { message: 'connection reset' };
    expect((await uploadAs(ACCOUNT_A)).failed).toBe(1);
    childDeleteError = null;
    calls.length = 0;

    await uploadAs(ACCOUNT_B);
    expect(calls).toEqual([]);

    await uploadAs(ACCOUNT_A);
    expect(uploads()).toEqual([expect.objectContaining({ user_id: ACCOUNT_A })]);
  });
});
