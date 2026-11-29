/**
 * TRAQ-BRIDGE-001 — useAssessment.save() wakes the cloud sync
 * (behavioral).
 *
 * Ordering contract: the enqueue runs only AFTER the durable
 * IndexedDB put resolves; a failed put never enqueues; a throwing
 * enqueue is surfaced (the local save already happened). First save
 * of a fresh assessment queues 'create', later saves 'update'.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import type { Assessment } from '@/types/traq';

const callOrder: string[] = [];
let stored: Assessment | undefined;

const putMock = vi.fn(async (value: Assessment) => {
  stored = value;
  callOrder.push('put');
  return 'ok';
});
const getMock = vi.fn<() => Promise<Assessment | undefined>>(async () => stored);

vi.mock('@/lib/db', () => ({
  db: {
    assessments: {
      put: (value: Assessment) => putMock(value),
      get: (...args: unknown[]) => getMock(...(args as [])),
    },
  },
}));

const queueAssessmentMock = vi.fn(() => {
  callOrder.push('enqueue');
});
const preserveRecoveryMock = vi.fn(async (snapshot: Assessment) => { void snapshot; });

// These tests isolate the existing primary-cloud ordering; the new atomic outbox has its own IDB tests.
vi.mock('@/services/2026-10-27_canopy-local-write', () => ({ canopyLocalWrite: (_id: string, write: () => Promise<unknown>) => write(), preserveEditorRecovery: (snapshot: Assessment) => preserveRecoveryMock(snapshot) }));

vi.mock('@/contexts/SyncContext', () => ({
  useSync: () => ({ queueAssessment: queueAssessmentMock }),
}));

import { useAssessment } from './useAssessment';

async function renderFreshAssessment() {
  const rendered = renderHook(() => useAssessment());
  await waitFor(() => expect(rendered.result.current.isLoading).toBe(false));
  expect(rendered.result.current.assessment).not.toBeNull();
  return rendered;
}

beforeEach(() => {
  vi.clearAllMocks();
  callOrder.length = 0;
  stored = undefined;
  getMock.mockImplementation(async () => stored);
  putMock.mockImplementation(async (value: Assessment) => {
    stored = value;
    callOrder.push('put');
    return 'ok';
  });
  queueAssessmentMock.mockImplementation(() => {
    callOrder.push('enqueue');
  });
});

describe('save() — durable put first, then enqueue', () => {
  it('enqueues only after the IndexedDB put resolves', async () => {
    const { result } = await renderFreshAssessment();

    await act(async () => {
      await result.current.save();
    });

    expect(putMock).toHaveBeenCalledTimes(1);
    expect(queueAssessmentMock).toHaveBeenCalledTimes(1);
    expect(callOrder).toEqual(['put', 'enqueue']);
    expect(result.current.error).toBeNull();
  });

  it("first save of a fresh assessment queues 'create', the second 'update'", async () => {
    const { result } = await renderFreshAssessment();

    await act(async () => {
      await result.current.save();
    });
    await act(async () => {
      await result.current.save();
    });

    expect(queueAssessmentMock).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ id: expect.any(String) }),
      'create'
    );
    expect(queueAssessmentMock).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ id: expect.any(String) }),
      'update'
    );
  });

  it("an existing assessment (loaded by id) queues 'update' from the first save", async () => {
    const existingId = 'existing-assessment-1';
    getMock.mockImplementationOnce(async () => {
      const { createEmptyAssessment } = await import('./useAssessment');
      const a = createEmptyAssessment();
      a.id = existingId;
      stored = a;
      return a;
    });

    const rendered = renderHook(() => useAssessment(existingId));
    await waitFor(() => expect(rendered.result.current.isLoading).toBe(false));

    await act(async () => {
      await rendered.result.current.save();
    });

    expect(queueAssessmentMock).toHaveBeenCalledWith(
      expect.objectContaining({ id: existingId }),
      'update'
    );
  });
});

describe('save() — failure modes are never silent', () => {
  it('keeps unsaved editor content and refuses to overwrite a concurrent incoming revision', async () => {
    const { result } = await renderFreshAssessment();
    await act(async () => { await result.current.save(); });
    await act(async () => { result.current.updateField('notes', 'Unsaved local edit'); });
    stored = { ...stored!, notes: 'New incoming Canopy revision' };
    let saved: boolean | undefined;
    await act(async () => { saved = await result.current.save(); });
    expect(saved).toBe(false);
    expect(result.current.assessment?.notes).toBe('Unsaved local edit');
    expect(stored.notes).toBe('New incoming Canopy revision');
    expect(result.current.error).toContain('while you were editing');
    expect(preserveRecoveryMock).toHaveBeenCalledWith(expect.objectContaining({ notes: 'Unsaved local edit' }));
    expect(queueAssessmentMock).toHaveBeenCalledTimes(1);
  });
  it('a failed put sets the error and never enqueues', async () => {
    putMock.mockImplementationOnce(async () => {
      throw new Error('IndexedDB write failed');
    });

    const { result } = await renderFreshAssessment();

    await act(async () => {
      await result.current.save();
    });

    expect(result.current.error).toBe('IndexedDB write failed');
    expect(queueAssessmentMock).not.toHaveBeenCalled();
    expect(result.current.isSaving).toBe(false);
  });

  it('a throwing enqueue is surfaced while the local save already happened', async () => {
    queueAssessmentMock.mockImplementationOnce(() => {
      throw new Error('QuotaExceededError');
    });

    const { result } = await renderFreshAssessment();

    await act(async () => {
      await result.current.save();
    });

    expect(putMock).toHaveBeenCalledTimes(1); // durability first
    expect(result.current.error).toContain('Saved on this device');
    expect(result.current.isSaving).toBe(false);
  });
});

describe('completion persists the completed snapshot', () => {
  it('writes and queues complete status before reporting success', async () => {
    const { result } = await renderFreshAssessment();
    let saved: boolean | undefined;
    await act(async () => {
      saved = await result.current.complete();
    });
    expect(saved).toBe(true);
    expect(putMock).toHaveBeenCalledWith(expect.objectContaining({ status: 'complete' }));
    expect(queueAssessmentMock).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'complete' }), 'create'
    );
    expect(result.current.assessment?.status).toBe('complete');
  });

  it('keeps the draft open when completion cannot be saved', async () => {
    const { result } = await renderFreshAssessment();
    putMock.mockRejectedValueOnce(new Error('Storage full'));
    let saved: boolean | undefined;
    await act(async () => {
      saved = await result.current.complete();
    });
    expect(saved).toBe(false);
    expect(result.current.assessment?.status).toBe('draft');
    expect(result.current.error).toBe('Storage full');
    expect(queueAssessmentMock).not.toHaveBeenCalled();
  });
});
