import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { DeleteAccountModal } from './DeleteAccountModal';
import { getSyncQueue, queueAssessmentSync } from '@/services/syncService';
import { createEmptyAssessment } from '@/hooks/useAssessment';

const authState = vi.hoisted(() => ({
  isAuthenticated: true,
  user: { id: 'user-1', email: 'arborist@example.test' },
  session: { access_token: 'jwt-synthetic-123' },
  signOut: vi.fn(),
}));

const syncState = vi.hoisted(() => ({
  pendingCount: 0,
  isOnline: true,
}));

const getSessionMock = vi.hoisted(() => vi.fn());

vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => authState,
}));

vi.mock('@/hooks/useSync', () => ({
  useSync: () => syncState,
}));

vi.mock('@/lib/supabase/client', () => ({
  getSupabaseClient: () => ({
    auth: {
      getSession: getSessionMock,
    },
  }),
}));

describe('DeleteAccountModal', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://synthetic-traq.supabase.co');
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'anon-synthetic-key');
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });

    authState.isAuthenticated = true;
    authState.user = { id: 'user-1', email: 'arborist@example.test' };
    authState.session = { access_token: 'jwt-synthetic-123' };
    authState.signOut.mockReset().mockResolvedValue(undefined);

    syncState.pendingCount = 0;
    syncState.isOnline = true;
    getSessionMock.mockReset().mockResolvedValue({ data: { session: authState.session } });
    localStorage.clear();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('requires typing DELETE before enabling submission and displays pending-queue warning', () => {
    syncState.pendingCount = 2;
    render(<DeleteAccountModal />);

    fireEvent.click(screen.getByRole('button', { name: 'Delete Account' }));

    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByText(/2 pending cloud uploads queued/i)).toBeInTheDocument();

    const submit = screen.getByRole('button', { name: 'Permanently Delete Account' });
    expect(submit).toBeDisabled();

    const input = screen.getByLabelText(/Type DELETE/i);
    fireEvent.change(input, { target: { value: 'delete' } });
    expect(submit).toBeDisabled();

    fireEvent.change(input, { target: { value: 'DELETE' } });
    expect(submit).toBeEnabled();
  });

  it('refuses deletion when offline and never calls fetch', () => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
    syncState.isOnline = false;
    const fetchSpy = vi.fn();
    globalThis.fetch = fetchSpy as unknown as typeof fetch;

    render(<DeleteAccountModal />);
    fireEvent.click(screen.getByRole('button', { name: 'Delete Account' }));

    expect(screen.getByText(/You are offline/i)).toBeInTheDocument();
    const input = screen.getByLabelText(/Type DELETE/i);
    fireEvent.change(input, { target: { value: 'DELETE' } });

    const submit = screen.getByRole('button', { name: 'Permanently Delete Account' });
    expect(submit).toBeDisabled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('calls delete-account edge function, clears queue, signs out locally, and invokes onDeleted on 200', async () => {
    localStorage.setItem('traq-sync-queue', '[{"id":"1"}]');
    localStorage.setItem('traq-last-sync', '2026-12-15T00:00:00Z');
    const onDeleted = vi.fn();

    const fetchSpy = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ deleted: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    globalThis.fetch = fetchSpy as unknown as typeof fetch;

    render(<DeleteAccountModal onDeleted={onDeleted} />);
    fireEvent.click(screen.getByRole('button', { name: 'Delete Account' }));
    fireEvent.change(screen.getByLabelText(/Type DELETE/i), { target: { value: 'DELETE' } });
    fireEvent.click(screen.getByRole('button', { name: 'Permanently Delete Account' }));

    await waitFor(() => expect(authState.signOut).toHaveBeenCalledTimes(1));
    expect(fetchSpy).toHaveBeenCalledWith(
      'https://synthetic-traq.supabase.co/functions/v1/delete-account',
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer jwt-synthetic-123',
          apikey: 'anon-synthetic-key',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ confirm: 'DELETE' }),
      },
    );
    expect(localStorage.getItem('traq-sync-queue')).toBeNull();
    expect(localStorage.getItem('traq-last-sync')).toBeNull();
    expect(onDeleted).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it("discards only the deleted account's pending uploads, not another account's", async () => {
    const mine = { ...createEmptyAssessment(), notes: 'made by user-1' };
    const theirs = { ...createEmptyAssessment(), notes: 'made by user-2' };
    queueAssessmentSync(mine, 'create', 'user-1');
    queueAssessmentSync(theirs, 'create', 'user-2');
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ deleted: true }), { status: 200 }),
    ) as unknown as typeof fetch;

    render(<DeleteAccountModal />);
    fireEvent.click(screen.getByRole('button', { name: 'Delete Account' }));
    fireEvent.change(screen.getByLabelText(/Type DELETE/i), { target: { value: 'DELETE' } });
    fireEvent.click(screen.getByRole('button', { name: 'Permanently Delete Account' }));

    await waitFor(() => expect(authState.signOut).toHaveBeenCalledTimes(1));
    expect(getSyncQueue().map((item) => item.entityId)).toEqual([theirs.id]);
  });

  it('keeps dialog open and does not sign out when server returns an error', async () => {
    const onDeleted = vi.fn();
    const fetchSpy = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ error: 'Storage cleanup failed', step: 'storage' }), {
        status: 503,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    globalThis.fetch = fetchSpy as unknown as typeof fetch;

    render(<DeleteAccountModal onDeleted={onDeleted} />);
    fireEvent.click(screen.getByRole('button', { name: 'Delete Account' }));
    fireEvent.change(screen.getByLabelText(/Type DELETE/i), { target: { value: 'DELETE' } });
    fireEvent.click(screen.getByRole('button', { name: 'Permanently Delete Account' }));

    await waitFor(() => expect(screen.getByText('Storage cleanup failed')).toBeInTheDocument());
    expect(authState.signOut).not.toHaveBeenCalled();
    expect(onDeleted).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });
});
