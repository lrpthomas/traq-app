/**
 * AuthContext: auth-event callback must stay synchronous (no auth-lock deadlock),
 * deferred profile work must never resurrect a stale/disposed session.
 * Synthetic users only; Supabase client, native auth, and router are mocked.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, act } from '@testing-library/react'
import type { AuthChangeEvent, Session } from '@supabase/supabase-js'
import { AuthProvider, useAuth } from './AuthContext'
import { PASSWORD_RECOVERY_KEY } from '@/lib/auth/2026-10-20_auth-callback'

type Listener = (event: AuthChangeEvent, session: Session | null) => unknown
type ProfileResult = { data: unknown; error: unknown }

const h = vi.hoisted(() => {
  const state: { listener: Listener | null } = { listener: null }
  const unsubscribe = vi.fn()
  const single = vi.fn()
  const builder: Record<string, unknown> = {}
  builder.select = vi.fn(() => builder)
  builder.eq = vi.fn(() => builder)
  builder.insert = vi.fn(() => builder)
  builder.update = vi.fn(() => builder)
  builder.single = single
  const from = vi.fn(() => builder)
  const onAuthStateChange = vi.fn()
  const getSession = vi.fn()
  const client = { from, auth: { onAuthStateChange, getSession } }
  const router = { replace: vi.fn(), push: vi.fn() }
  return { state, unsubscribe, single, builder, from, onAuthStateChange, getSession, client, router }
})

vi.mock('@/lib/supabase/client', () => ({
  getSupabaseClient: () => h.client, // stable identity: effect must not re-subscribe
  createClient: () => h.client,
}))

vi.mock('@/lib/auth/2026-10-20_native-auth', () => ({
  isNativeAuthPlatform: vi.fn(() => false),
  listenForNativeAuthCallbacks: vi.fn(() => () => {}),
  openNativeOAuth: vi.fn(),
}))

vi.mock('next/navigation', () => ({
  useRouter: () => h.router,
}))

// ---- helpers ---------------------------------------------------------------

function deferred<T>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>(r => { resolve = r })
  return { promise, resolve }
}

function syntheticSession(id: string): Session {
  return {
    access_token: `synthetic-${id}`,
    refresh_token: `synthetic-refresh-${id}`,
    token_type: 'bearer',
    expires_in: 3600,
    user: {
      id,
      email: `${id}@example.test`,
      user_metadata: {},
      app_metadata: {},
      aud: 'authenticated',
      created_at: '2026-01-01T00:00:00Z',
    },
  } as unknown as Session
}

const profileRow = (id: string) => ({ id, email: `${id}@example.test`, display_name: null, avatar_url: null })

function Probe() {
  const a = useAuth()
  return (
    <div>
      <span data-testid="loading">{String(a.isLoading)}</span>
      <span data-testid="authed">{String(a.isAuthenticated)}</span>
      <span data-testid="user">{a.user?.id ?? 'none'}</span>
      <span data-testid="profile">{(a.profile as { id?: string } | null)?.id ?? 'none'}</span>
    </div>
  )
}

const renderProvider = () => render(<AuthProvider><Probe /></AuthProvider>)
const text = (id: string) => screen.getByTestId(id).textContent

function emit(event: AuthChangeEvent, session: Session | null): unknown {
  if (!h.state.listener) throw new Error('no auth listener registered')
  let ret: unknown
  act(() => { ret = h.state.listener!(event, session) })
  return ret
}

/** Real-timer flush: lets the provider's setTimeout(0) and following microtasks run. */
async function flush() {
  for (let i = 0; i < 3; i++) {
    await act(async () => { await new Promise(r => setTimeout(r, 0)) })
  }
}

async function renderSettledSignedOut() {
  const utils = renderProvider()
  await waitFor(() => expect(text('loading')).toBe('false'))
  return utils
}

// ---- setup -----------------------------------------------------------------

beforeEach(() => {
  vi.clearAllMocks()
  h.single.mockReset()
  h.getSession.mockReset()
  h.onAuthStateChange.mockReset()
  h.state.listener = null
  h.onAuthStateChange.mockImplementation((cb: Listener) => {
    h.state.listener = cb
    return { data: { subscription: { unsubscribe: h.unsubscribe } } }
  })
  h.getSession.mockImplementation(() => Promise.resolve({ data: { session: null } }))
  h.single.mockImplementation(() => new Promise(() => {})) // default: never settles
  window.sessionStorage.clear()
})

afterEach(() => {
  vi.clearAllMocks()
  vi.restoreAllMocks()
  window.sessionStorage.clear()
})

// ---- tests -----------------------------------------------------------------

describe('AuthProvider', () => {
  it('renders signed-out after initial getSession resolves with no session', async () => {
    renderProvider()
    expect(text('loading')).toBe('true')
    await waitFor(() => expect(text('loading')).toBe('false'))
    expect(text('authed')).toBe('false')
    expect(text('user')).toBe('none')
    expect(text('profile')).toBe('none')
    expect(h.onAuthStateChange).toHaveBeenCalledTimes(1)
    expect(h.from).not.toHaveBeenCalled()
  })

  it('auth event callback returns undefined synchronously and does no Supabase I/O inline', async () => {
    await renderSettledSignedOut()
    let ret: unknown = 'unset'
    let fromCallsDuringCallback = -1
    act(() => {
      ret = h.state.listener!('SIGNED_IN', syntheticSession('user-a'))
      fromCallsDuringCallback = h.from.mock.calls.length
    })
    expect(ret).toBeUndefined()
    expect(ret).not.toBeInstanceOf(Promise)
    expect(fromCallsDuringCallback).toBe(0) // profile work deferred off the auth lock
    await waitFor(() => expect(h.single).toHaveBeenCalledTimes(1)) // ...but does happen later
  })

  it('SIGNED_IN resolves to an authenticated state with profile (positive control)', async () => {
    await renderSettledSignedOut()
    h.single.mockResolvedValueOnce({ data: profileRow('user-a'), error: null } satisfies ProfileResult)
    emit('SIGNED_IN', syntheticSession('user-a'))
    await waitFor(() => expect(text('profile')).toBe('user-a'))
    expect(text('authed')).toBe('true')
    expect(text('user')).toBe('user-a')
  })

  it('a deferred SIGNED_IN profile result cannot re-authenticate after SIGNED_OUT', async () => {
    await renderSettledSignedOut()
    const pending = deferred<ProfileResult>()
    h.single.mockReturnValueOnce(pending.promise)

    emit('SIGNED_IN', syntheticSession('user-a'))
    await waitFor(() => expect(h.single).toHaveBeenCalledTimes(1)) // fetch in flight

    expect(emit('SIGNED_OUT', null)).toBeUndefined()
    expect(text('authed')).toBe('false')

    await act(async () => {
      pending.resolve({ data: profileRow('user-a'), error: null })
      await pending.promise
    })
    await flush()

    expect(text('authed')).toBe('false')
    expect(text('user')).toBe('none')
    expect(text('profile')).toBe('none')
  })

  it('SIGNED_OUT before the deferred profile work starts skips the DB entirely', async () => {
    await renderSettledSignedOut()
    act(() => {
      h.state.listener!('SIGNED_IN', syntheticSession('user-a'))
      h.state.listener!('SIGNED_OUT', null)
    })
    await flush()
    expect(h.from).not.toHaveBeenCalled()
    expect(text('authed')).toBe('false')
  })

  it('a late initial getSession does not override an auth event that already arrived', async () => {
    const initial = deferred<{ data: { session: Session | null } }>()
    h.getSession.mockImplementationOnce(() => initial.promise)
    h.single.mockResolvedValueOnce({ data: profileRow('user-a'), error: null })
    renderProvider()

    emit('SIGNED_IN', syntheticSession('user-a'))
    await waitFor(() => expect(text('authed')).toBe('true'))

    await act(async () => {
      initial.resolve({ data: { session: null } })
      await initial.promise
    })
    await flush()
    expect(text('authed')).toBe('true')
    expect(text('user')).toBe('user-a')
  })

  it('unmount unsubscribes; an in-flight profile result is dropped without errors', async () => {
    const { unmount } = await renderSettledSignedOut()
    const pending = deferred<ProfileResult>()
    h.single.mockReturnValueOnce(pending.promise)

    emit('SIGNED_IN', syntheticSession('user-a'))
    await waitFor(() => expect(h.single).toHaveBeenCalledTimes(1))

    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    unmount()
    expect(h.unsubscribe).toHaveBeenCalledTimes(1)

    await act(async () => {
      pending.resolve({ data: profileRow('user-a'), error: null })
      await pending.promise
    })
    await flush()

    expect(errorSpy).not.toHaveBeenCalled()
    expect(h.builder.insert).not.toHaveBeenCalled()
  })

  it('unmount before the deferred timer fires prevents any profile fetch', async () => {
    const { unmount } = await renderSettledSignedOut()
    act(() => { h.state.listener!('SIGNED_IN', syntheticSession('user-a')) })
    unmount()
    await flush()
    expect(h.unsubscribe).toHaveBeenCalledTimes(1)
    expect(h.from).not.toHaveBeenCalled()
  })

  it('PASSWORD_RECOVERY sets the session-storage flag and SIGNED_OUT clears it', async () => {
    await renderSettledSignedOut()
    expect(window.sessionStorage.getItem(PASSWORD_RECOVERY_KEY)).toBeNull()

    expect(emit('PASSWORD_RECOVERY', syntheticSession('user-r'))).toBeUndefined()
    const stored = window.sessionStorage.getItem(PASSWORD_RECOVERY_KEY)
    expect(stored).not.toBeNull()
    expect(JSON.parse(stored!)).toMatchObject({ userId: 'user-r' })
    expect(Number.isFinite(JSON.parse(stored!).at)).toBe(true)

    emit('SIGNED_OUT', null)
    expect(window.sessionStorage.getItem(PASSWORD_RECOVERY_KEY)).toBeNull()
  })

  it('useAuth throws outside the provider', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(() => render(<Probe />)).toThrow('useAuth must be used within an AuthProvider')
  })
})
