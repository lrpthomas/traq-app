/**
 * A request that never answers must not hold up the uploads behind it.
 * Real Supabase client over a synthetic fetch; no network is used.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/db', () => ({ db: { assessments: { update: vi.fn(async () => 1) } } }));

import { createEmptyAssessment } from '@/hooks/useAssessment';

const ACCOUNT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
/** Longer than any single request may take, far shorter than "forever". */
const TWO_MINUTES = 2 * 60 * 1000;

/** Like fetch on a dead connection: settles only if the caller aborts. */
function neverAnswers(init?: RequestInit): Promise<Response> {
  return new Promise((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
  });
}
const answers = (body: unknown = null, status = 200) =>
  Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetModules();
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://synthetic-traq.example.test');
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'synthetic-anon-key');
  localStorage.clear();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('a stalled upload request', () => {
  it('fails and stays queued for retry while the next assessment uploads', async () => {
    const stalled = createEmptyAssessment();
    const next = createEmptyAssessment();
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) =>
      String(input).includes('/rest/v1/assessments') && String(init?.body).includes(stalled.id)
        ? neverAnswers(init)
        : answers()));
    const { getSyncQueue, processQueue, queueAssessmentSync } = await import('./syncService');
    const { getSupabaseClient } = await import('@/lib/supabase/client');
    vi.spyOn(getSupabaseClient().auth, 'getSession').mockResolvedValue(
      { data: { session: { user: { id: ACCOUNT } } }, error: null } as never,
    );
    queueAssessmentSync(stalled, 'create', ACCOUNT);
    queueAssessmentSync(next, 'create', ACCOUNT);

    const finished = vi.fn();
    void processQueue(ACCOUNT, null).then(finished);
    await vi.advanceTimersByTimeAsync(TWO_MINUTES);

    expect(finished).toHaveBeenCalledWith(expect.objectContaining({ success: 1, failed: 1 }));
    expect(finished.mock.calls[0][0].errors[0]).toMatch(/timed out/i);
    expect(getSyncQueue().map((item) => [item.entityId, item.retryCount])).toEqual([[stalled.id, 1]]);
  });

  it('on the map mirror is recorded as an error and does not hold up the upload', async () => {
    vi.stubGlobal('fetch', vi.fn((_input: RequestInfo | URL, init?: RequestInit) => neverAnswers(init)));
    vi.doMock('@/lib/supabase/client', () => ({
      getSupabaseClient: () => ({
        auth: { getSession: async () => ({ data: { session: { access_token: 'synthetic' } } }) },
      }),
    }));
    const { mirrorAssessment } = await import('./mirrorService');

    const finished = vi.fn();
    void mirrorAssessment(createEmptyAssessment()).then(finished);
    await vi.advanceTimersByTimeAsync(TWO_MINUTES);
    vi.doUnmock('@/lib/supabase/client');

    expect(finished).toHaveBeenCalledWith(expect.objectContaining({
      state: 'error', detail: expect.stringMatching(/timed out/i),
    }));
  });
});

describe('fetchWithTimeout', () => {
  it('also ends a response whose body stalls after the headers', async () => {
    vi.stubGlobal('fetch', vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) =>
      ({ text: () => neverAnswers(init) }) as unknown as Response));
    const { fetchWithTimeout } = await import('@/lib/2026-12-25_fetch-with-timeout');

    const response = await fetchWithTimeout('https://synthetic-traq.example.test/rest/v1/assessments');
    const failed = vi.fn();
    void response.text().catch(failed);
    await vi.advanceTimersByTimeAsync(TWO_MINUTES);

    expect(failed).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringMatching(/timed out/i) }));
  });

  it("passes on the caller's own abort and gives attachments longer", async () => {
    vi.stubGlobal('fetch', vi.fn((_input: RequestInfo | URL, init?: RequestInit) => neverAnswers(init)));
    const { fetchWithTimeout } = await import('@/lib/2026-12-25_fetch-with-timeout');

    const caller = new AbortController();
    const cancelled = fetchWithTimeout('https://synthetic-traq.example.test/rest/v1/x', { signal: caller.signal });
    caller.abort(new Error('cancelled by caller'));
    await expect(cancelled).rejects.toThrow('cancelled by caller');

    const settled = vi.fn();
    void fetchWithTimeout('https://synthetic-traq.example.test/storage/v1/object/x').catch(settled);
    await vi.advanceTimersByTimeAsync(TWO_MINUTES);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
    expect(settled).toHaveBeenCalledOnce();
  });
});
