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

function makeClient() {
  const record = (table: string, method: string, data: unknown) => calls.push({ table, method, data });
  return {
    from: (table: string) => ({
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

import { getSyncQueue, processQueue, queueAssessmentSync } from './syncService';
import { createEmptyAssessment } from '@/hooks/useAssessment';
import type { Assessment } from '@/types/traq';

const ACCOUNT_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

function syntheticAssessment(notes: string): Assessment {
  return { ...createEmptyAssessment(), notes };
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

    await processQueue(ACCOUNT_A, null);
    expect(getSyncQueue()).toHaveLength(1);

    await processQueue(ACCOUNT_A, null);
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

    await processQueue(ACCOUNT_A, null);

    expect(uploads().map((row) => row.notes)).toEqual(['first record', 'second record, new']);
    expect(getSyncQueue()).toHaveLength(0);
  });
});
