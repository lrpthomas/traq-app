import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SyncProvider, useSync } from './SyncContext'
import { SyncStatus } from '@/components/sync/SyncStatus'
import type { Assessment } from '@/types/traq'

const h = vi.hoisted(() => ({
  user: { id: 'synthetic-user' } as { id: string } | null,
  team: null as { id: string } | null,
  fullSync: vi.fn(),
  processQueue: vi.fn(),
  getSyncState: vi.fn(),
  queueAssessmentSync: vi.fn(),
  channel: { on: vi.fn(), subscribe: vi.fn() },
}))
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ isAuthenticated: Boolean(h.user), user: h.user }) }))
vi.mock('@/hooks/useTeam', () => ({ useTeam: () => ({ currentTeam: h.team }) }))
vi.mock('@/lib/supabase/client', () => ({
  getSupabaseClient: () => ({ channel: () => h.channel, removeChannel: vi.fn() }),
}))
vi.mock('@/services/syncService', () => ({
  getSyncState: h.getSyncState,
  processQueue: h.processQueue,
  fullSync: h.fullSync,
  queueAssessmentSync: h.queueAssessmentSync,
  CLOUD_RECOVERY_UNAVAILABLE: 'Cloud recovery is not available. Use Backup & Restore.',
}))

function Probe() {
  const state = useSync()
  return <>
    <button onClick={state.triggerFullSync}>Recover</button>
    <button onClick={state.triggerSync}>Upload</button>
    <button onClick={() => { void state.triggerSync(); void state.triggerFullSync() }}>Both</button>
    <button onClick={() => state.queueAssessment({ id: 'synthetic' } as Assessment, 'update')}>Queue</button>
    <output data-testid="state">{state.status}: {state.error}</output>
    <output data-testid="busy">{String(state.isSyncing)}</output>
    <output data-testid="pending">{state.pendingCount}</output>
    <output data-testid="recovery">{state.recoveryNotice}</output>
  </>
}

beforeEach(() => {
  vi.clearAllMocks()
  h.user = { id: 'synthetic-user' }
  h.team = null
  h.channel.on.mockReturnValue(h.channel)
  h.channel.subscribe.mockReturnValue(h.channel)
  h.processQueue.mockResolvedValue({ success: 0, failed: 0, errors: [] })
  h.fullSync.mockResolvedValue({ pushed: { success: 0, failed: 0 }, pulled: { added: 0, updated: 0 }, recovery: { available: false, notice: 'Cloud recovery is not available. Use Backup & Restore.' }, errors: [] })
  h.getSyncState.mockReturnValue({ status: 'idle', lastSyncedAt: null, pendingCount: 0, error: null, isOnline: true })
})
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks() })

it('successful uploads with unavailable recovery stay nonfatal and keep the capability notice', async () => {
  h.fullSync.mockResolvedValue({
    pushed: { success: 0, failed: 0 }, pulled: { added: 0, updated: 0 },
    recovery: { available: false, notice: 'Cloud recovery is not available. Use Backup & Restore.' },
    errors: [],
  })
  await act(async () => { render(<SyncProvider><Probe /></SyncProvider>) })
  await waitFor(() => expect(screen.getByTestId('busy')).toHaveTextContent('false'))
  fireEvent.click(screen.getByText('Recover'))
  await waitFor(() => expect(h.fullSync).toHaveBeenCalledOnce())
  await waitFor(() => expect(screen.getByTestId('state')).toHaveTextContent('idle:'))
  expect(screen.getByTestId('recovery')).toHaveTextContent('Cloud recovery is not available')
  expect(screen.getByTestId('busy')).toHaveTextContent('false')
})

it('keeps an upload error through realtime refresh and always exposes pending uploads', async () => {
  h.fullSync.mockResolvedValue({
    pushed: { success: 0, failed: 1 }, pulled: { added: 0, updated: 0 },
    recovery: { available: false, notice: 'Cloud recovery is not available. Use Backup & Restore.' },
    errors: ['Synthetic upload failure'],
  })
  await act(async () => { render(<SyncProvider><Probe /><SyncStatus variant="full" /></SyncProvider>) })
  fireEvent.click(screen.getByText('Recover'))
  await waitFor(() => expect(screen.getByTestId('state')).toHaveTextContent('error: Synthetic upload failure'))
  h.getSyncState.mockReturnValue({ status: 'idle', lastSyncedAt: null, pendingCount: 3, error: null, isOnline: true })
  const onChange = h.channel.on.mock.calls[0][2]
  await act(async () => { onChange({ eventType: 'UPDATE' }) })
  expect(screen.getByTestId('state')).toHaveTextContent('error: Synthetic upload failure')
  expect(screen.getByTestId('pending')).toHaveTextContent('3')
  expect(screen.getByText('Assessment upload failed')).toBeInTheDocument()
  expect(screen.getByText('3 uploads pending')).toBeInTheDocument()
})

it('initial and reconnect processing only upload queued assessments, never attempt recovery', async () => {
  await act(async () => { render(<SyncProvider><Probe /></SyncProvider>) })
  expect(h.processQueue).toHaveBeenCalledOnce()
  expect(h.fullSync).not.toHaveBeenCalled()
  const initialCalls = h.processQueue.mock.calls.length
  await act(async () => { window.dispatchEvent(new Event('offline')) })
  await act(async () => { window.dispatchEvent(new Event('online')) })
  await waitFor(() => expect(h.processQueue.mock.calls.length).toBe(initialCalls + 1))
  expect(h.fullSync).not.toHaveBeenCalled()
})

it('keeps an automatic upload failure through its storage refresh', async () => {
  h.processQueue.mockResolvedValue({ success: 0, failed: 1, errors: ['Synthetic upload failure'] })
  await act(async () => { render(<SyncProvider><Probe /></SyncProvider>) })
  await waitFor(() => expect(screen.getByTestId('state')).toHaveTextContent('error: Synthetic upload failure'))
  expect(h.fullSync).not.toHaveBeenCalled()
})

it('reconnect uses the current team instead of the team captured at mount', async () => {
  h.team = { id: 'team-a' }
  const view = render(<SyncProvider><Probe /></SyncProvider>)
  await act(async () => {})
  h.team = { id: 'team-b' }
  await act(async () => { view.rerender(<SyncProvider><Probe /></SyncProvider>) })
  h.processQueue.mockClear()
  await act(async () => { window.dispatchEvent(new Event('offline')) })
  await act(async () => { window.dispatchEvent(new Event('online')) })
  expect(h.processQueue).toHaveBeenCalledExactlyOnceWith('synthetic-user', 'team-b', expect.any(Function))
})

it('the interval reads a queue populated after mount without a React queue-count refresh', async () => {
  vi.useFakeTimers()
  await act(async () => { render(<SyncProvider><Probe /></SyncProvider>) })
  h.processQueue.mockClear()
  h.getSyncState.mockReturnValue({ status: 'idle', lastSyncedAt: null, pendingCount: 2, error: null, isOnline: true })
  await act(async () => { await vi.advanceTimersByTimeAsync(5 * 60 * 1000) })
  expect(h.processQueue).toHaveBeenCalledOnce()
  expect(h.fullSync).not.toHaveBeenCalled()
})

it('admits one request across same-tick manual and reconnect triggers, then unlocks', async () => {
  await act(async () => { render(<SyncProvider><Probe /></SyncProvider>) })
  h.processQueue.mockClear()
  let finish!: (value: { success: number; failed: number; errors: string[] }) => void
  h.processQueue.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  fireEvent.click(screen.getByText('Both'))
  await act(async () => { window.dispatchEvent(new Event('online')) })
  expect(h.processQueue).toHaveBeenCalledOnce()
  expect(h.fullSync).not.toHaveBeenCalled()
  expect(screen.getByTestId('busy')).toHaveTextContent('true')
  await act(async () => { finish({ success: 0, failed: 0, errors: [] }) })
  fireEvent.click(screen.getByText('Recover'))
  await waitFor(() => expect(h.fullSync).toHaveBeenCalledOnce())
})

it('a deferred upload uses current authentication and does not run after sign-out', async () => {
  vi.useFakeTimers()
  const view = render(<SyncProvider><Probe /></SyncProvider>)
  await act(async () => {})
  h.processQueue.mockClear()
  fireEvent.click(screen.getByText('Queue'))
  h.user = null
  await act(async () => { view.rerender(<SyncProvider><Probe /></SyncProvider>) })
  await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
  expect(h.processQueue).not.toHaveBeenCalled()
})

it('unmount cancels the pending debounce and interval', async () => {
  vi.useFakeTimers()
  const view = render(<SyncProvider><Probe /></SyncProvider>)
  await act(async () => {})
  h.processQueue.mockClear()
  fireEvent.click(screen.getByText('Queue'))
  view.unmount()
  await act(async () => { await vi.advanceTimersByTimeAsync(6 * 60 * 1000) })
  expect(h.processQueue).not.toHaveBeenCalled()
})

it('a rejected upload releases the shared in-flight guard for a subsequent retry', async () => {
  await act(async () => { render(<SyncProvider><Probe /></SyncProvider>) })
  h.processQueue.mockClear()
  h.processQueue.mockRejectedValueOnce(new Error('Synthetic transport failure'))
  fireEvent.click(screen.getByText('Upload'))
  await waitFor(() => expect(screen.getByTestId('state')).toHaveTextContent('error: Synthetic transport failure'))
  fireEvent.click(screen.getByText('Upload'))
  await waitFor(() => expect(screen.getByTestId('state')).toHaveTextContent('idle:'))
  expect(h.processQueue).toHaveBeenCalledTimes(2)
  expect(screen.getByTestId('busy')).toHaveTextContent('false')
})

it('rapid queued edits debounce to one upload after the most recent edit', async () => {
  vi.useFakeTimers()
  await act(async () => { render(<SyncProvider><Probe /></SyncProvider>) })
  h.processQueue.mockClear()
  fireEvent.click(screen.getByText('Queue'))
  await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
  fireEvent.click(screen.getByText('Queue'))
  await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
  expect(h.processQueue).not.toHaveBeenCalled()
  await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
  expect(h.processQueue).toHaveBeenCalledOnce()
})

it('an edit whose upload request arrives mid-upload is sent as soon as that upload ends', async () => {
  vi.useFakeTimers()
  await act(async () => { render(<SyncProvider><Probe /></SyncProvider>) })
  h.processQueue.mockClear()
  let finish!: (value: { success: number; failed: number; errors: string[] }) => void
  h.processQueue.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  fireEvent.click(screen.getByText('Upload'))
  fireEvent.click(screen.getByText('Queue'))
  h.getSyncState.mockReturnValue({ status: 'idle', lastSyncedAt: null, pendingCount: 1, error: null, isOnline: true })
  await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
  expect(h.processQueue).toHaveBeenCalledOnce()
  await act(async () => { finish({ success: 1, failed: 0, errors: [] }) })
  expect(h.processQueue).toHaveBeenCalledTimes(2)
  expect(screen.getByTestId('busy')).toHaveTextContent('false')
})

it('queues work under the signed-in account and counts only its uploads after a switch', async () => {
  vi.useFakeTimers()
  const view = render(<SyncProvider><Probe /></SyncProvider>)
  await act(async () => {})
  fireEvent.click(screen.getByText('Queue'))
  expect(h.queueAssessmentSync).toHaveBeenCalledWith({ id: 'synthetic' }, 'update', 'synthetic-user')
  h.getSyncState.mockImplementation((userId: string) => ({
    status: 'idle', lastSyncedAt: null, pendingCount: userId === 'second-user' ? 0 : 1, error: null, isOnline: true,
  }))
  h.user = { id: 'second-user' }
  await act(async () => { view.rerender(<SyncProvider><Probe /></SyncProvider>) })
  expect(h.getSyncState).toHaveBeenLastCalledWith('second-user')
  expect(screen.getByTestId('pending')).toHaveTextContent('0')
})
