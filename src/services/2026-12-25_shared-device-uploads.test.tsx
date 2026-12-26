/**
 * Two accounts on one device, against a cloud that enforces the repo's own
 * row-level security policies. T1 to T7 are the review cases for this branch.
 * Real queue and provider; the cloud is src/test/2026-12-25_fake-cloud.ts.
 * Synthetic data only.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { FakeCloud } from '@/test/2026-12-25_fake-cloud';

const h = vi.hoisted(() => ({
  cloud: null as unknown as import('@/test/2026-12-25_fake-cloud').FakeCloud,
  user: null as { id: string } | null,
  team: null as { id: string } | null,
  mirrorAssessment: vi.fn(),
}));
vi.mock('@/lib/supabase/client', () => ({ getSupabaseClient: () => h.cloud.client() }));
vi.mock('./mirrorService', () => ({ mirrorAssessment: h.mirrorAssessment }));
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ isAuthenticated: Boolean(h.user), user: h.user }) }));
vi.mock('@/hooks/useTeam', () => ({ useTeam: () => ({ currentTeam: h.team }) }));

import {
  cancelAssessmentSync,
  discardAccountQueue,
  getSyncQueue,
  getSyncState,
  processQueue,
  queueAssessmentSync,
} from './syncService';
import { SyncFloatingIndicator, SyncStatus } from '@/components/sync/SyncStatus';
import { SyncProvider, useSync } from '@/contexts/SyncContext';
import { createEmptyAssessment } from '@/hooks/useAssessment';
import type { Assessment } from '@/types/traq';

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const TEAM = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const QUEUE_KEY = 'traq-sync-queue';

const cloud = new FakeCloud();
h.cloud = cloud;

const record = (notes: string): Assessment => ({ ...createEmptyAssessment(), notes });
const edited = (assessment: Assessment, notes: string): Assessment => ({ ...assessment, notes });
const cloudNotes = (id: string) => cloud.row(id)?.notes;

/** Upload as one account, signed in for the whole run. */
async function uploadAs(user: string, team: string | null = null) {
  cloud.session = user;
  return processQueue(user, team);
}
/** A record this account uploaded with a version that kept no record of owners. */
function uploadedByOldVersion(user: string, notes: string, team: string | null = null): Assessment {
  const assessment = record(notes);
  cloud.tables.assessments.push({ id: assessment.id, user_id: user, team_id: team, notes });
  return assessment;
}
/** A queue entry as the released version stored it. */
function queueAsOldVersion(assessment: Assessment, operation: 'create' | 'update', retryCount = 0) {
  localStorage.setItem(QUEUE_KEY, JSON.stringify([{
    id: 'old-entry', operation, entityType: 'assessment', entityId: assessment.id,
    entityData: assessment, createdAt: '2026-12-01T10:00:00.000Z', retryCount,
  }]));
}

beforeEach(() => {
  localStorage.clear();
  cloud.reset();
  h.user = h.team = null;
  h.mirrorAssessment.mockReset().mockResolvedValue(undefined);
});
afterEach(cleanup);

describe('a record with no recorded owner', () => {
  it('T1: is not taken from its owner by an account that signs in first and is refused', async () => {
    const work = uploadedByOldVersion(A, 'v1');
    queueAsOldVersion(edited(work, 'A unsent edit'), 'update');

    await uploadAs(B);
    expect(cloudNotes(work.id)).toBe('v1');
    expect(getSyncState(A).pendingCount).toBe(1);

    await uploadAs(A);
    await uploadAs(A);
    expect(cloudNotes(work.id)).toBe('A unsent edit');
    expect(cloud.row(work.id)?.user_id).toBe(A);
    expect(getSyncQueue()).toEqual([]);
  });

  it('T2: still uploads for its owner after another account edited it once', async () => {
    const work = uploadedByOldVersion(A, 'v1');
    queueAssessmentSync(edited(work, 'B edit'), 'update', B);
    await uploadAs(B);
    expect(cloudNotes(work.id)).toBe('v1');

    queueAssessmentSync(edited(work, 'A edit'), 'update', A);
    await uploadAs(A);
    expect(cloudNotes(work.id)).toBe('A edit');
    expect(getSyncQueue()).toEqual([]);
  });

  it('keeps retrying for its owner when the first try after another account fails', async () => {
    const work = uploadedByOldVersion(A, 'v1');
    queueAssessmentSync(edited(work, 'B edit'), 'update', B);
    await uploadAs(B);

    cloud.fail = () => ({ message: 'connection reset' });
    expect((await uploadAs(A)).errors[0]).toContain('connection reset');
    // The five-minute retry runs only while something is pending.
    expect(getSyncState(A).pendingCount).toBe(1);
    cloud.fail = null;
    await uploadAs(A);
    expect(cloudNotes(work.id)).toBe('B edit');
  });
});

describe('deleting a record whose first upload was queued as an update', () => {
  it('T3: during that upload leaves no copy in the cloud', async () => {
    const draft = record('field-tool draft');
    queueAssessmentSync(draft, 'update', A);
    cloud.before = ({ method }) => { if (method === 'upsert') cancelAssessmentSync(draft.id); };
    await uploadAs(A);
    cloud.before = null;
    await uploadAs(A);
    expect(cloud.row(draft.id)).toBeUndefined();
    expect(getSyncQueue()).toEqual([]);
    expect(h.mirrorAssessment).not.toHaveBeenCalled();
  });

  it('T4: after it failed part way leaves no copy in the cloud', async () => {
    const draft = record('restored backup');
    queueAssessmentSync(draft, 'update', A);
    cloud.fail = ({ table }) => (table === 'assessment_targets' ? { message: 'connection reset' } : null);
    expect((await uploadAs(A)).failed).toBe(1);
    expect(cloud.row(draft.id)).toBeDefined();
    cloud.fail = null;

    cancelAssessmentSync(draft.id);
    await uploadAs(A);
    expect(cloud.row(draft.id)).toBeUndefined();
    expect(getSyncQueue()).toEqual([]);
  });

  it('also when it was edited again between the failed upload and the delete', async () => {
    const draft = record('field-tool draft');
    queueAssessmentSync(draft, 'update', A);
    cloud.fail = ({ table }) => (table === 'assessment_targets' ? { message: 'connection reset' } : null);
    await uploadAs(A);
    cloud.fail = null;
    queueAssessmentSync(edited(draft, 'second edit'), 'update', A);
    cancelAssessmentSync(draft.id);
    await uploadAs(A);
    expect(cloud.row(draft.id)).toBeUndefined();
  });

  it('just before that upload starts sends nothing at all', async () => {
    const draft = record('field-tool draft');
    queueAssessmentSync(draft, 'update', A);
    cloud.after = ({ method }) => { if (method === 'select') cancelAssessmentSync(draft.id); };
    await uploadAs(A);
    expect(cloud.writes()).toEqual([]);
    expect(getSyncQueue()).toEqual([]);
  });

  it('leaves a copy that had finished uploading before the edit', async () => {
    const work = uploadedByOldVersion(A, 'v1');
    queueAssessmentSync(edited(work, 'v2'), 'update', A);
    cloud.fail = ({ table }) => (table === 'assessment_targets' ? { message: 'connection reset' } : null);
    await uploadAs(A);
    cloud.fail = null;
    cancelAssessmentSync(work.id);
    await uploadAs(A);
    expect(cloud.row(work.id)).toBeDefined();
  });

  it('by another account waits for the account that holds the copy', async () => {
    const draft = record('field-tool draft');
    queueAssessmentSync(draft, 'update', A);
    // The cloud stored the row, but the reply never arrived.
    cloud.after = ({ method }) => { if (method === 'upsert') throw new Error('Request timed out after 30 seconds'); };
    expect((await uploadAs(A)).failed).toBe(1);
    cloud.after = null;
    cancelAssessmentSync(draft.id);

    await uploadAs(B);
    expect(getSyncState(B)).toMatchObject({ pendingCount: 0, waitingCount: 1 });
    await uploadAs(A);
    expect(cloud.row(draft.id)).toBeUndefined();
    expect(getSyncQueue()).toEqual([]);
  });

  it('waits for the owner when an old, half-finished upload was refused for another account', async () => {
    const work = uploadedByOldVersion(A, 'partial');
    queueAsOldVersion(work, 'create', 1);
    await uploadAs(B);
    cancelAssessmentSync(work.id, B);
    await uploadAs(B);
    expect(cloud.row(work.id)).toBeDefined();
    expect(getSyncQueue()).toHaveLength(1);
    await uploadAs(A);
    expect(cloud.row(work.id)).toBeUndefined();
    expect(getSyncQueue()).toEqual([]);
  });

  it('asks every account whose first upload ended without an answer', async () => {
    const work = record('made signed out');
    queueAssessmentSync(work, 'create');
    cloud.fail = ({ method }) => (method === 'upsert' ? { message: 'connection reset' } : null);
    await uploadAs(A);
    await uploadAs(B);
    cloud.fail = null;
    // A's request reached the cloud after all.
    cloud.tables.assessments.push({ id: work.id, user_id: A, team_id: null });
    cancelAssessmentSync(work.id);
    await uploadAs(B);
    expect(cloud.row(work.id)).toBeDefined();
    await uploadAs(A);
    expect(cloud.row(work.id)).toBeUndefined();
    expect(getSyncQueue()).toEqual([]);
  });
});

describe('deleting a record while the cloud is refusing its upload', () => {
  /** Delete the record on the device while the next upload request is in flight. */
  const deleteDuringUpload = (id: string, user: string) => {
    cloud.before = ({ method }) => {
      if (method !== 'upsert') return;
      cloud.before = null;
      cancelAssessmentSync(id, user);
    };
  };
  const refuseUpserts = () => {
    cloud.fail = ({ method }) => (method === 'upsert'
      ? { code: '42501', message: 'new row violates row-level security policy' } as { message: string } : null);
  };

  it.each(['create', 'update'] as const)(
    "leaves the owner's finished copy alone (%s queued by the released version)", async (operation) => {
      const work = uploadedByOldVersion(A, 'finished');
      cloud.tables.assessment_targets.push({ id: 'target', assessment_id: work.id });
      queueAsOldVersion(edited(work, 'A unsent edit'), operation);
      deleteDuringUpload(work.id, B);
      await uploadAs(B);
      expect(getSyncQueue()).toEqual([]);

      await uploadAs(A);
      expect(cloudNotes(work.id)).toBe('finished');
      expect(cloud.tables.assessment_targets).toHaveLength(1);
    });

  it('sends no cloud delete for the owner through the app itself', async () => {
    const work = uploadedByOldVersion(A, 'finished');
    queueAsOldVersion(edited(work, 'A unsent edit'), 'update');
    deleteDuringUpload(work.id, B);
    await uploadAs(B);

    h.user = { id: A };
    cloud.session = A;
    await act(async () => { render(<SyncProvider><SyncStatus variant="full" /></SyncProvider>); });
    await waitFor(() => expect(screen.getByText('Assessment uploads idle')).toBeInTheDocument());
    expect(cloud.row(work.id)).toBeDefined();
    expect(cloud.calls.some((call) => call.method === 'delete')).toBe(false);
  });

  it('leaves no delete that no account can finish', async () => {
    const work = uploadedByOldVersion(A, 'v1');
    queueAssessmentSync(edited(work, 'B edit'), 'update', B);
    deleteDuringUpload(work.id, B);
    await uploadAs(B);
    expect(getSyncQueue()).toEqual([]);
    expect(getSyncState(A).waitingCount).toBe(0);
    expect(cloudNotes(work.id)).toBe('v1');
  });

  it("clears an account's own new work, with no error for a record that is gone", async () => {
    const work = record('made by A');
    queueAssessmentSync(work, 'create', A);
    refuseUpserts();
    deleteDuringUpload(work.id, A);
    expect(await uploadAs(A)).toMatchObject({ failed: 0, errors: [] });
    expect(getSyncQueue()).toEqual([]);
  });

  it("still removes the owner's half-finished copy left by the released version", async () => {
    const work = uploadedByOldVersion(A, 'partial');
    queueAsOldVersion(work, 'create', 1);
    deleteDuringUpload(work.id, B);
    await uploadAs(B);
    await uploadAs(B);
    expect(getSyncState(B)).toMatchObject({ pendingCount: 0, waitingCount: 1 });

    await uploadAs(A);
    expect(cloud.row(work.id)).toBeUndefined();
    expect(getSyncQueue()).toEqual([]);
  });

  it('still removes a copy another account may have left before the refusal', async () => {
    const work = record('made signed out');
    queueAssessmentSync(work, 'create');
    // A's request was stored, but the reply never arrived.
    cloud.after = ({ method }) => { if (method === 'upsert') throw new Error('Request timed out after 30 seconds'); };
    await uploadAs(A);
    cloud.after = null;
    deleteDuringUpload(work.id, B);
    await uploadAs(B);
    expect(cloud.row(work.id)).toBeDefined();

    await uploadAs(A);
    expect(cloud.row(work.id)).toBeUndefined();
    expect(getSyncQueue()).toEqual([]);
  });
});

it('a failed upload from the released version, deleted while signed out, does not wait for ever', async () => {
  const work = record('never reached the cloud');
  queueAsOldVersion(work, 'create', 1);
  cancelAssessmentSync(work.id);
  await uploadAs(A);
  expect(getSyncQueue()).toEqual([]);
});

it('the same delete made by one account is not finished by another that sees no copy', async () => {
  const work = uploadedByOldVersion(A, 'partial');
  queueAsOldVersion(work, 'create', 1);
  cancelAssessmentSync(work.id, A);
  await uploadAs(B);
  expect(getSyncState(B)).toMatchObject({ pendingCount: 0, waitingCount: 1 });
  await uploadAs(A);
  expect(cloud.row(work.id)).toBeUndefined();
  expect(getSyncQueue()).toEqual([]);
});

it('a failed upload from the released version, deleted before its retry, does not wait for ever', async () => {
  const work = record('never reached the cloud');
  queueAsOldVersion(work, 'create', 1);
  h.user = { id: A };
  cloud.session = A;
  let remove: (id: string) => void = () => undefined;
  const Remove = () => { remove = useSync().cancelAssessment; return null; };
  cloud.fail = () => ({ message: 'connection reset' });
  await act(async () => { render(<SyncProvider><Remove /></SyncProvider>); });
  cloud.fail = null;

  act(() => remove(work.id));
  await act(async () => { await uploadAs(A); });
  expect(getSyncQueue()).toEqual([]);
  expect(getSyncState(A)).toMatchObject({ pendingCount: 0, waitingCount: 0 });
});

describe('a session change partway through a queue', () => {
  it("T5: does not use up the first account's queued cloud delete", async () => {
    const removed = record('to be removed');
    const kept = record('uploads first');
    queueAssessmentSync(removed, 'create', A);
    cloud.fail = ({ table }) => (table === 'assessment_targets' ? { message: 'connection reset' } : null);
    await uploadAs(A);
    cloud.fail = null;
    cancelAssessmentSync(removed.id);
    queueAssessmentSync(kept, 'create', A);
    localStorage.setItem(QUEUE_KEY, JSON.stringify(getSyncQueue().reverse()));

    cloud.after = ({ method }) => { if (method === 'upsert') cloud.session = B; };
    await uploadAs(A);
    cloud.after = null;
    expect(cloud.row(removed.id)).toBeDefined();
    expect(cloud.calls.some((call) => call.as === B)).toBe(false);

    await uploadAs(A);
    expect(cloud.row(removed.id)).toBeUndefined();
    expect(cloud.row(kept.id)?.user_id).toBe(A);
    expect(getSyncQueue()).toEqual([]);
  });

  it.each([['to another account', B], ['to signed out', null]] as const)(
    '%s during the cloud delete itself keeps the delete queued', async (_name, next) => {
      const work = record('to be removed');
      queueAssessmentSync(work, 'create', A);
      cloud.fail = ({ table }) => (table === 'assessment_targets' ? { message: 'connection reset' } : null);
      await uploadAs(A);
      cloud.fail = null;
      cancelAssessmentSync(work.id);

      cloud.before = ({ method }) => { if (method === 'delete') cloud.session = next; };
      await uploadAs(A);
      cloud.before = null;
      expect(cloud.row(work.id)).toBeDefined();
      await uploadAs(A);
      expect(cloud.row(work.id)).toBeUndefined();
    });

  it('during an upload keeps that upload queued, unblamed, for its own account', async () => {
    const work = record('made by A');
    queueAssessmentSync(work, 'create', A);
    cloud.before = ({ method }) => { if (method === 'upsert') cloud.session = B; };
    const result = await uploadAs(A);
    cloud.before = null;
    expect(result.success).toBe(0);
    expect(result.errors).toHaveLength(1);
    expect(cloud.row(work.id)).toBeUndefined();
    expect(getSyncState(A)).toMatchObject({ pendingCount: 1, waitingCount: 0 });

    await uploadAs(A);
    expect(cloud.row(work.id)?.user_id).toBe(A);
  });
});

describe("another account's record", () => {
  it('T6: an edit the account may not upload is kept and shown, not reported as idle', async () => {
    const work = record('A');
    queueAssessmentSync(work, 'create', A);
    await uploadAs(A);
    queueAssessmentSync(edited(work, 'B edit'), 'update', B);

    h.user = { id: B };
    cloud.session = B;
    render(<SyncProvider><SyncStatus variant="full" /><SyncStatus /><SyncFloatingIndicator /></SyncProvider>);
    await waitFor(() => expect(screen.getByText('Waiting for another account')).toBeInTheDocument());
    expect(getSyncState(B)).toMatchObject({ pendingCount: 0, waitingCount: 1 });
    expect(screen.getByText(/1 change saved on this device/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Waiting for another account;/ })).toBeInTheDocument();
    expect(screen.getByText('1 waiting for another account')).toBeInTheDocument();
    expect(screen.queryByText('Assessment uploads idle')).not.toBeInTheDocument();
    expect(cloudNotes(work.id)).toBe('A');
    expect(getSyncQueue()).toHaveLength(1);

    await act(async () => { await uploadAs(A); });
    expect(cloud.row(work.id)).toMatchObject({ notes: 'B edit', user_id: A });
  });

  it('T7: a teammate the policies allow uploads an edit, and the record keeps its owner and team', async () => {
    cloud.members = [{ team: TEAM, user: A, role: 'owner' }, { team: TEAM, user: B, role: 'editor' }];
    const work = record('A');
    queueAssessmentSync(work, 'create', A);
    await uploadAs(A, TEAM);
    h.mirrorAssessment.mockClear();
    queueAssessmentSync(edited(work, 'B team edit'), 'update', B);

    // B has no team selected, which must not take the record out of the team.
    expect(await uploadAs(B, null)).toEqual({ success: 1, failed: 0, errors: [] });
    expect(cloud.row(work.id)).toMatchObject({ notes: 'B team edit', user_id: A, team_id: TEAM });
    // The map links a record to the first account that sends it, for good.
    expect(h.mirrorAssessment).not.toHaveBeenCalled();

    queueAssessmentSync(edited(work, 'A again'), 'update', A);
    await uploadAs(A, TEAM);
    expect(cloud.row(work.id)).toMatchObject({ notes: 'A again', user_id: A });
    expect(getSyncQueue()).toEqual([]);
  });

  it('a teammate can also edit a team record uploaded by the old version', async () => {
    cloud.members = [{ team: TEAM, user: A, role: 'owner' }, { team: TEAM, user: B, role: 'admin' }];
    const work = uploadedByOldVersion(A, 'v1', TEAM);
    queueAssessmentSync(edited(work, 'B team edit'), 'update', B);
    await uploadAs(B, TEAM);
    expect(cloud.row(work.id)).toMatchObject({ notes: 'B team edit', user_id: A, team_id: TEAM });
  });

  it('a team viewer cannot upload an edit, and it waits instead of being dropped', async () => {
    cloud.members = [{ team: TEAM, user: A, role: 'owner' }, { team: TEAM, user: B, role: 'viewer' }];
    const work = uploadedByOldVersion(A, 'v1', TEAM);
    queueAssessmentSync(edited(work, 'viewer edit'), 'update', B);
    expect((await uploadAs(B, TEAM)).success).toBe(0);
    expect(cloudNotes(work.id)).toBe('v1');
    expect(getSyncState(B)).toMatchObject({ pendingCount: 0, waitingCount: 1 });
  });

  it("a teammate does not send the owner's own unsent edit", async () => {
    cloud.members = [{ team: TEAM, user: A, role: 'owner' }, { team: TEAM, user: B, role: 'editor' }];
    const work = uploadedByOldVersion(A, 'v1', TEAM);
    queueAssessmentSync(edited(work, 'A unsent edit'), 'update', A);
    await uploadAs(B, TEAM);
    expect(cloud.writes()).toEqual([]);
    expect(getSyncState(B)).toMatchObject({ pendingCount: 0, waitingCount: 1 });
    await uploadAs(A, TEAM);
    expect(cloudNotes(work.id)).toBe('A unsent edit');
  });
});

describe('unsent new work', () => {
  it.each(['create', 'update'] as const)(
    'first saved by one account (queued as %s) is never uploaded as another', async (operation) => {
      const work = record('made by A');
      queueAssessmentSync(work, operation, A);
      queueAssessmentSync(edited(work, 'then edited under B'), 'update', B);
      await uploadAs(B);
      expect(cloud.writes()).toEqual([]);
      expect(getSyncState(B)).toMatchObject({ pendingCount: 0, waitingCount: 1 });

      await uploadAs(A);
      expect(cloud.row(work.id)).toMatchObject({ user_id: A, notes: 'then edited under B' });
    });

  it('refused by the cloud for the account that made it is an error, not a wait', async () => {
    const work = record('made by A');
    queueAssessmentSync(work, 'create', A);
    cloud.fail = ({ method }) => (method === 'upsert'
      ? { code: '42501', message: 'new row violates row-level security policy' } as { message: string } : null);
    const result = await uploadAs(A);
    expect(result.failed).toBe(1);
    expect(result.errors[0]).toContain('row-level security');
    expect(getSyncState(A)).toMatchObject({ pendingCount: 1, waitingCount: 0 });
  });
});

it("a refused update to the account's own record is an error, not a wait for another account", async () => {
  const work = record('v1');
  queueAssessmentSync(work, 'create', A);
  await uploadAs(A);
  queueAssessmentSync(edited(work, 'v2'), 'update', A);
  cloud.fail = ({ method }) => (method === 'upsert'
    ? { code: '42501', message: 'new row violates row-level security policy' } as { message: string } : null);
  // The first try uses the owner recorded here, the second asks the cloud.
  for (let attempt = 0; attempt < 2; attempt++) {
    const result = await uploadAs(A);
    expect(result.failed).toBe(1);
    expect(result.errors[0]).toContain('row-level security');
    expect(getSyncState(A)).toMatchObject({ pendingCount: 1, waitingCount: 0 });
  }
  cloud.fail = null;
  await uploadAs(A);
  expect(cloudNotes(work.id)).toBe('v2');
});

it("deleting an account keeps the real owner's edit that the account could not upload", async () => {
  const work = uploadedByOldVersion(A, 'v1');
  queueAssessmentSync(edited(work, 'B edit'), 'update', B);
  queueAssessmentSync(record('only B'), 'create', B);
  await uploadAs(B);
  queueAssessmentSync(edited(work, 'A edit'), 'update', A);
  discardAccountQueue(B);
  expect(getSyncQueue().map((item) => item.entityId)).toEqual([work.id]);
  await uploadAs(A);
  expect(cloudNotes(work.id)).toBe('A edit');
});

describe('an account that no longer exists', () => {
  const C = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  /** The account was deleted on another device or on the web: this one is not told. */
  const deleteAccountElsewhere = (user: string) => {
    cloud.tables.assessments = cloud.tables.assessments.filter((row) => row.user_id !== user);
  };

  it('does not lock later accounts out of the records it uploaded', async () => {
    const works = ['one', 'two', 'three'].map(record);
    works.forEach((work) => queueAssessmentSync(work, 'create', A));
    await uploadAs(A);
    deleteAccountElsewhere(A);

    works.forEach((work) => queueAssessmentSync(edited(work, `${work.notes} edited`), 'update', C));
    h.user = { id: C };
    cloud.session = C;
    await act(async () => { render(<SyncProvider><SyncStatus variant="full" /></SyncProvider>); });
    await waitFor(() => expect(screen.getByText('Assessment uploads idle')).toBeInTheDocument());
    expect(cloud.tables.assessments.map((row) => [row.notes, row.user_id]))
      .toEqual([['one edited', C], ['two edited', C], ['three edited', C]]);
    expect(getSyncQueue()).toEqual([]);
  });

  it('does not lock them out when it also left an unsent edit', async () => {
    const work = record('v1');
    queueAssessmentSync(work, 'create', A);
    await uploadAs(A);
    queueAssessmentSync(edited(work, 'A unsent edit'), 'update', A);
    deleteAccountElsewhere(A);
    await uploadAs(C);
    expect(cloud.row(work.id)).toBeUndefined();

    queueAssessmentSync(edited(work, 'C edit'), 'update', C);
    await uploadAs(C);
    expect(cloud.row(work.id)).toMatchObject({ notes: 'C edit', user_id: C });
    expect(getSyncQueue()).toEqual([]);
  });

  it('does not lock out a third account after a second one was refused', async () => {
    const work = uploadedByOldVersion(A, 'v1');
    queueAssessmentSync(edited(work, 'B edit'), 'update', B);
    await uploadAs(B);
    deleteAccountElsewhere(A);
    queueAssessmentSync(edited(work, 'C edit'), 'update', C);
    await uploadAs(C);
    expect(cloud.row(work.id)).toMatchObject({ notes: 'C edit', user_id: C });
    expect(getSyncQueue()).toEqual([]);
  });

  it('is told apart from one that still exists by the cloud refusing the upload', async () => {
    const work = record('A');
    queueAssessmentSync(work, 'create', A);
    await uploadAs(A);
    queueAssessmentSync(edited(work, 'C edit'), 'update', C);
    await uploadAs(C);
    await uploadAs(C);
    expect(cloud.row(work.id)).toMatchObject({ notes: 'A', user_id: A });
    expect(getSyncState(C)).toMatchObject({ pendingCount: 0, waitingCount: 1 });
    // The refused tries left no copy, so a local delete has nothing to remove.
    cancelAssessmentSync(work.id, C);
    expect(getSyncQueue()).toEqual([]);
  });
});

describe('deleting a record after its first upload finished', () => {
  it.each([['create', A], ['update', A], ['create', B], ['update', B]] as const)(
    'leaves the finished copy while a newer edit waits (queued as %s, deleted by %s)', async (operation, deleter) => {
      const work = record('v1');
      queueAssessmentSync(work, operation, A);
      cloud.before = ({ method }) => {
        if (method !== 'upsert') return;
        cloud.before = null;
        queueAssessmentSync(edited(work, 'v2'), 'update', A);
      };
      expect(await uploadAs(A)).toMatchObject({ success: 1, failed: 0 });
      expect(getSyncQueue()).toHaveLength(1);

      cancelAssessmentSync(work.id, deleter);
      await uploadAs(A);
      expect(cloudNotes(work.id)).toBe('v1');
      expect(getSyncQueue()).toEqual([]);
    });

  it('leaves it while the map copy is being sent', async () => {
    const work = record('v1');
    queueAssessmentSync(work, 'create', A);
    h.mirrorAssessment.mockImplementation(async () => { cancelAssessmentSync(work.id, A); });
    await uploadAs(A);
    await uploadAs(A);
    expect(cloudNotes(work.id)).toBe('v1');
    expect(getSyncQueue()).toEqual([]);
  });
});

describe('deleting an account on this device', () => {
  it("keeps another account's edit to a record the deleted account had edited first", async () => {
    const work = uploadedByOldVersion(A, 'v1');
    queueAssessmentSync(edited(work, 'B edit'), 'update', B);
    queueAssessmentSync(edited(work, 'A edit'), 'update', A);
    discardAccountQueue(B);
    expect(getSyncState(A).pendingCount).toBe(1);
    await uploadAs(A);
    expect(cloudNotes(work.id)).toBe('A edit');
    expect(getSyncQueue()).toEqual([]);
  });

  it("keeps another account's edit to the deleted account's own record", async () => {
    const work = record('B');
    queueAssessmentSync(work, 'create', B);
    await uploadAs(B);
    queueAssessmentSync(edited(work, 'A edit'), 'update', A);
    await uploadAs(A);
    cloud.tables.assessments = [];
    discardAccountQueue(B);
    expect(getSyncState(A)).toMatchObject({ pendingCount: 1, waitingCount: 0 });
    await uploadAs(A);
    expect(cloud.row(work.id)).toMatchObject({ notes: 'A edit', user_id: A });
  });

  it('keeps a released-version edit, which does not say who made it', async () => {
    const work = uploadedByOldVersion(A, 'v1');
    queueAsOldVersion(edited(work, 'A unsent edit'), 'update');
    cloud.fail = () => ({ message: 'connection reset' });
    await uploadAs(B);
    cloud.fail = null;
    discardAccountQueue(B);
    await uploadAs(A);
    expect(cloudNotes(work.id)).toBe('A unsent edit');
  });

  it("keeps the deleted account's edit to a record the cloud says is someone else's", async () => {
    const work = uploadedByOldVersion(A, 'v1');
    queueAssessmentSync(edited(work, 'B edit'), 'update', B);
    await uploadAs(B);
    discardAccountQueue(B);
    await uploadAs(A);
    expect(cloudNotes(work.id)).toBe('B edit');
  });

  it('drops its own unsent work, also when that was last edited signed out', () => {
    const work = record('made by B');
    queueAssessmentSync(work, 'create', B);
    queueAssessmentSync(edited(work, 'edited signed out'), 'update');
    discardAccountQueue(B);
    expect(getSyncQueue()).toEqual([]);
  });
});

describe('queue entries from the released version', () => {
  it("one account's later edit to such an entry is not uploaded as another", async () => {
    const work = record('made before the app was updated');
    queueAsOldVersion(work, 'create');
    queueAssessmentSync(edited(work, 'A edit'), 'update', A);
    await uploadAs(B);
    expect(cloud.writes()).toEqual([]);
    await uploadAs(A);
    expect(cloud.row(work.id)).toMatchObject({ notes: 'A edit', user_id: A });
  });

  it('a restored record belongs to who saved it, not to who had deleted it', async () => {
    const work = record('old failed upload');
    queueAsOldVersion(work, 'create', 1);
    cancelAssessmentSync(work.id, B);
    queueAssessmentSync(edited(work, 'restored by A'), 'update', A);
    await uploadAs(A);
    expect(cloud.row(work.id)).toMatchObject({ notes: 'restored by A', user_id: A });
    expect(getSyncQueue()).toEqual([]);
  });

  it('deleting a failed update leaves the cloud copy, which may be a finished record', async () => {
    const work = uploadedByOldVersion(A, 'finished');
    queueAsOldVersion(edited(work, 'unsent'), 'update', 1);
    cancelAssessmentSync(work.id, A);
    await uploadAs(A);
    expect(cloudNotes(work.id)).toBe('finished');
    expect(getSyncQueue()).toEqual([]);
  });
});
