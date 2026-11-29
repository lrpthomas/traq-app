import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';

const fake = vi.hoisted(() => ({
  config: { id: 'connection', namespace: 'installation', mode: 'manual', url: 'https://example.supabase.co', publicKey: 'sb_publishable_test' },
  run: vi.fn(async () => {}), invalidate: vi.fn(), include: vi.fn(async () => {}),
  changed: null as null | ((value: string) => void),
  sessionUser: { id: 'canopy-user', email: 'synthetic@example.invalid' },
}));
vi.mock('@/lib/db', () => ({ db: { canopyConfig: {
  get: async () => fake.config, put: async (value: typeof fake.config) => { fake.config = value; },
} } }));
vi.mock('dexie', () => ({ liveQuery: () => ({ subscribe: ({ next }: { next: (value: string) => void }) => {
  fake.changed = next; return { unsubscribe: vi.fn() };
} }) }));
vi.mock('@/services/2026-10-27_canopy-sync', () => ({ CanopySyncEngine: class {
  run = fake.run; invalidate = fake.invalidate; include = fake.include;
} }));
vi.mock('@/services/2026-10-27_canopy-transport', () => ({
  createCanopyClient: () => ({ auth: {
    signInWithPassword: async () => ({ data: { user: fake.sessionUser }, error: null }),
    signOut: async () => ({}), stopAutoRefresh: async () => {},
  }, from: () => ({ select: () => ({ order: async () => ({ data: [{ id: 'project-a', name: 'Synthetic project' }], error: null }) }) }) }),
  canopyTransport: () => ({}),
}));
vi.mock('@/services/2026-10-27_canopy-contract', async () => {
  // No runtime import of the backup/database in these controller tests.
  return { canonical: JSON.stringify, scopeKey: (scope: unknown) => JSON.stringify(scope) };
});
import { CanopyProvider, useCanopy } from './2026-10-27_CanopyContext';
const wrapper = ({ children }: { children: ReactNode }) => <CanopyProvider>{children}</CanopyProvider>;

beforeEach(() => {
  vi.clearAllMocks(); fake.changed = null;
  fake.config = { id: 'connection', namespace: 'installation', mode: 'manual', url: 'https://example.supabase.co', publicKey: 'sb_publishable_test' };
  fake.run.mockImplementation(async () => {});
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
});
afterEach(() => { vi.useRealTimers(); });
async function ready() {
  const hook = renderHook(() => useCanopy(), { wrapper });
  await waitFor(() => expect(hook.result.current.config).not.toBeNull());
  await act(() => hook.result.current.connect('https://example.supabase.co', 'sb_publishable_test', 'synthetic@example.invalid', 'synthetic-test-only'));
  await act(() => hook.result.current.selectProject('project-a'));
  return hook;
}

describe('Canopy controller modes and lifecycle', () => {
  it('starts disconnected even when connection metadata exists, and never reuses TRAQ auth', async () => {
    const hook = renderHook(() => useCanopy(), { wrapper });
    await waitFor(() => expect(hook.result.current.config).not.toBeNull());
    expect(hook.result.current.connected).toBe(false); expect(hook.result.current.scope).toBeNull(); expect(fake.run).not.toHaveBeenCalled();
    hook.unmount();
  });
  it('manual mode never transfers on saved edits, reconnect, or interval; Sync now does', async () => {
    const hook = await ready(); vi.useFakeTimers();
    act(() => { fake.changed?.('first edit'); window.dispatchEvent(new Event('online')); });
    await act(() => vi.advanceTimersByTimeAsync(65_000));
    expect(fake.run).not.toHaveBeenCalled();
    await act(() => hook.result.current.run()); expect(fake.run).toHaveBeenCalledWith('manual', undefined);
    hook.unmount();
  });
  it('automatic mode debounces durable edits and reconnect, and does not busy-loop unchanged observations', async () => {
    const hook = await ready(); vi.useFakeTimers();
    await act(() => hook.result.current.setMode('auto'));
    act(() => { fake.changed?.('new edit'); fake.changed?.('new edit'); window.dispatchEvent(new Event('online')); });
    await act(() => vi.advanceTimersByTimeAsync(2000)); expect(fake.run).toHaveBeenCalledTimes(1);
    act(() => fake.changed?.('new edit'));
    await act(() => vi.advanceTimersByTimeAsync(3000)); expect(fake.run).toHaveBeenCalledTimes(1);
    hook.unmount();
  });
  it('reviewed mode plans on reconnect but only passes selected approvals when explicitly requested', async () => {
    const hook = await ready(); vi.useFakeTimers();
    await act(() => hook.result.current.setMode('reviewed'));
    await act(() => vi.advanceTimersByTimeAsync(2000)); expect(fake.run).toHaveBeenLastCalledWith('reviewed', undefined);
    const approvals = [{ key: 'row', fingerprint: 'exact snapshot', choice: 'local' as const }];
    await act(() => hook.result.current.run(approvals)); expect(fake.run).toHaveBeenLastCalledWith('reviewed', approvals);
    hook.unmount();
  });
  it('cancels scheduled transfers on disconnect and suppresses old in-flight errors', async () => {
    const hook = await ready(); vi.useFakeTimers();
    await act(() => hook.result.current.setMode('auto')); await act(() => hook.result.current.disconnect());
    await act(() => vi.advanceTimersByTimeAsync(3000)); expect(fake.run).not.toHaveBeenCalled(); expect(hook.result.current.connected).toBe(false);
    hook.unmount();
    vi.useRealTimers(); const active = await ready();
    let reject!: (error: Error) => void;
    fake.run.mockImplementation(() => new Promise<void>((_resolve, fail) => { reject = fail; }));
    let pending!: Promise<void>;
    act(() => { pending = active.result.current.run(); });
    await act(() => active.result.current.disconnect());
    await act(async () => { reject(new Error('Old account error')); await pending; });
    expect(active.result.current.error).toBe(''); expect(active.result.current.scope).toBeNull();
    active.unmount();
  });
  it('stays offline without transfers and defers until an actual online event', async () => {
    const hook = await ready(); vi.useFakeTimers();
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
    await act(() => hook.result.current.setMode('auto')); act(() => fake.changed?.('offline edit'));
    await act(() => vi.advanceTimersByTimeAsync(3000)); expect(fake.run).not.toHaveBeenCalled();
    await act(() => hook.result.current.run()); expect(hook.result.current.error).toContain('Offline');
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    act(() => window.dispatchEvent(new Event('online'))); await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(fake.run).toHaveBeenCalledTimes(1); hook.unmount();
  });
});
