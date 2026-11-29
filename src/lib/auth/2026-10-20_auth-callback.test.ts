import { describe, it, expect, vi } from 'vitest'
import {
  safeInternalPath,
  parseAuthCallbackQuery,
  parseNativeAuthCallbackUrl,
  buildAuthRedirectUrl,
  isTrustedSupabaseAuthorizeUrl,
  completeNativeAuthCallback,
  destinationForSession,
  markPasswordRecovery,
  isPasswordRecoveryPending,
  clearPasswordRecovery,
  validateNewPassword,
  loginErrorPath,
  webCallbackOutcome,
  claimCallbackCode,
  HANDLED_CODES_KEY,
  PASSWORD_RECOVERY_KEY,
  PASSWORD_RECOVERY_TTL_MS,
  type FlagStorage,
} from './2026-10-20_auth-callback'

const CODE = 'b7c1a2d4-1111-4222-8333-944455556666' // synthetic

function memoryStorage(): FlagStorage & { data: Map<string, string> } {
  const data = new Map<string, string>()
  return {
    data,
    getItem: k => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
    removeItem: k => void data.delete(k),
  }
}

describe('safeInternalPath', () => {
  it('keeps same-origin relative paths with query and hash', () => {
    expect(safeInternalPath('/')).toBe('/')
    expect(safeInternalPath('/settings?tab=a#x')).toBe('/settings?tab=a#x')
    expect(safeInternalPath('/assessment/edit/?id=1')).toBe('/assessment/edit/?id=1')
  })
  it.each([
    'https://evil.example',
    '//evil.example',
    '/\\evil.example',
    '\\\\evil.example',
    'javascript:alert(1)',
    ' /settings',
    '/a\tb',
    '/a\nb',
    '/..//evil.example',
    '/auth/callback?next=/x',
    '/auth/callback/',
    '',
  ])('rejects %j', value => {
    expect(safeInternalPath(value)).toBe('/')
  })
  it('rejects non-strings and overlong values', () => {
    expect(safeInternalPath(null)).toBe('/')
    expect(safeInternalPath(42)).toBe('/')
    expect(safeInternalPath('/' + 'a'.repeat(600))).toBe('/')
  })
  it('honours a custom fallback', () => {
    expect(safeInternalPath('//x', '/login')).toBe('/login')
  })
})

describe('parseNativeAuthCallbackUrl', () => {
  it('accepts the exact callback with a PKCE code', () => {
    expect(parseNativeAuthCallbackUrl(`com.traq.app://auth/callback?code=${CODE}`))
      .toEqual({ kind: 'code', code: CODE, next: '/', recovery: false })
    expect(parseNativeAuthCallbackUrl(`com.traq.app://auth/callback/?code=${CODE}&next=%2Fsettings`))
      .toEqual({ kind: 'code', code: CODE, next: '/settings', recovery: false })
  })
  it.each([
    `com.traq.appx://auth/callback?code=${CODE}`,
    `com.traq.app://evil/callback?code=${CODE}`,
    `com.traq.app://auth/callbackx?code=${CODE}`,
    `com.traq.app://auth/callback//x?code=${CODE}`,
    `com.traq.app://auth@evil/callback?code=${CODE}`,
    `https://auth/callback?code=${CODE}`,
    `https://traq.lrpdm.com/auth/callback?code=${CODE}`,
  ])('ignores foreign URL %s', url => {
    expect(parseNativeAuthCallbackUrl(url)).toBeNull()
  })
  it('ignores non-strings and oversized input', () => {
    expect(parseNativeAuthCallbackUrl(undefined)).toBeNull()
    expect(parseNativeAuthCallbackUrl(`com.traq.app://auth/callback?code=${'a'.repeat(5000)}`)).toBeNull()
  })
  it('sanitises provider errors and unsafe next', () => {
    expect(parseNativeAuthCallbackUrl('com.traq.app://auth/callback?error=access_denied&next=https%3A%2F%2Fevil'))
      .toEqual({ kind: 'error', errorCode: 'access_denied', next: '/', recovery: false })
    expect(parseNativeAuthCallbackUrl('com.traq.app://auth/callback?error=%3Cscript%3E'))
      .toMatchObject({ kind: 'error', errorCode: 'auth_callback_error' })
    expect(parseNativeAuthCallbackUrl('com.traq.app://auth/callback#error=otp_expired'))
      .toMatchObject({ kind: 'error', errorCode: 'otp_expired' })
  })
  it('never treats fragment tokens as a session', () => {
    expect(parseNativeAuthCallbackUrl('com.traq.app://auth/callback#access_token=x&refresh_token=y'))
      .toEqual({ kind: 'missing', next: '/', recovery: false })
  })
  it('rejects malformed codes', () => {
    expect(parseNativeAuthCallbackUrl('com.traq.app://auth/callback?code=a%20b'))
      .toMatchObject({ kind: 'error', errorCode: 'auth_callback_error' })
  })
  it('reads the recovery marker', () => {
    expect(parseNativeAuthCallbackUrl(`com.traq.app://auth/callback?flow=recovery&code=${CODE}`))
      .toMatchObject({ kind: 'code', recovery: true })
  })
})

describe('parseAuthCallbackQuery (web)', () => {
  it('parses with or without leading ?', () => {
    expect(parseAuthCallbackQuery(`?code=${CODE}`)).toMatchObject({ kind: 'code' })
    expect(parseAuthCallbackQuery('next=%2F%2Fevil')).toEqual({ kind: 'missing', next: '/', recovery: false })
  })
})

describe('buildAuthRedirectUrl', () => {
  it('builds native and web callbacks', () => {
    expect(buildAuthRedirectUrl({ native: true })).toBe('com.traq.app://auth/callback')
    expect(buildAuthRedirectUrl({ native: false, webOrigin: 'https://traq.lrpdm.com' }))
      .toBe('https://traq.lrpdm.com/auth/callback')
  })
  it('adds recovery marker and only safe next', () => {
    expect(buildAuthRedirectUrl({ native: true, recovery: true })).toBe('com.traq.app://auth/callback?flow=recovery')
    expect(buildAuthRedirectUrl({ native: true, next: '//evil' })).toBe('com.traq.app://auth/callback')
    expect(buildAuthRedirectUrl({ native: true, next: '/settings' }))
      .toBe('com.traq.app://auth/callback?next=%2Fsettings')
  })
  it('requires an http(s) origin on web', () => {
    expect(() => buildAuthRedirectUrl({ native: false })).toThrow()
    expect(() => buildAuthRedirectUrl({ native: false, webOrigin: 'capacitor://localhost' })).toThrow()
  })
})

describe('isTrustedSupabaseAuthorizeUrl', () => {
  const base = 'https://kxjsvpqwdhmmczslbtgq.supabase.co'
  it('accepts only https authorize on the configured origin', () => {
    expect(isTrustedSupabaseAuthorizeUrl(`${base}/auth/v1/authorize?provider=google`, base)).toBe(true)
    expect(isTrustedSupabaseAuthorizeUrl('https://evil.example/auth/v1/authorize', base)).toBe(false)
    expect(isTrustedSupabaseAuthorizeUrl(`${base}/rest/v1/users`, base)).toBe(false)
    expect(isTrustedSupabaseAuthorizeUrl(`http://kxjsvpqwdhmmczslbtgq.supabase.co/auth/v1/authorize`, base)).toBe(false)
    expect(isTrustedSupabaseAuthorizeUrl(null, base)).toBe(false)
    expect(isTrustedSupabaseAuthorizeUrl(`${base}/auth/v1/authorize`, undefined)).toBe(false)
  })
})

const USER = 'user-a' // synthetic
const OTHER_USER = 'user-b' // synthetic
// Shapes mirror auth-js exchangeCodeForSession / getSession results.
const exchanged = (redirectType: string | null) => ({
  data: { user: { id: USER }, session: { user: { id: USER } }, redirectType },
  error: null,
})
const exchangeFailed = {
  data: { user: null, session: null, redirectType: null },
  error: { name: 'AuthPKCEGrantCodeExchangeError' },
}
const noSession = { data: { session: null }, error: null }
const hasSession = { data: { session: { user: { id: USER } } }, error: null }

function authClient(exchangeResult: unknown, sessionResult: unknown = noSession) {
  return {
    exchangeCodeForSession: vi.fn().mockResolvedValue(exchangeResult),
    getSession: vi.fn().mockResolvedValue(sessionResult),
  }
}

describe('completeNativeAuthCallback', () => {
  const parsedCode = { kind: 'code' as const, code: CODE, next: '/settings', recovery: false }

  it('exchanges once and returns the safe next path', async () => {
    const client = authClient(exchanged(null))
    const onRecovery = vi.fn()
    await expect(completeNativeAuthCallback(parsedCode, client, onRecovery)).resolves.toBe('/settings')
    expect(client.exchangeCodeForSession).toHaveBeenCalledTimes(1)
    expect(client.exchangeCodeForSession).toHaveBeenCalledWith(CODE)
    expect(onRecovery).not.toHaveBeenCalled()
  })
  it('routes verified recovery to /reset-password and marks it for that user', async () => {
    const onRecovery = vi.fn()
    await expect(completeNativeAuthCallback(parsedCode, authClient(exchanged('PASSWORD_RECOVERY')), onRecovery))
      .resolves.toBe('/reset-password')
    expect(onRecovery).toHaveBeenCalledWith(USER)
  })
  it('maps exchange errors, throws and session-less results to a generic login error', async () => {
    await expect(completeNativeAuthCallback(parsedCode, authClient(exchangeFailed), vi.fn()))
      .resolves.toBe('/login?error=auth_callback_error')
    const throwing = {
      exchangeCodeForSession: vi.fn().mockRejectedValue(new Error('network')),
      getSession: vi.fn().mockResolvedValue(noSession),
    }
    await expect(completeNativeAuthCallback(parsedCode, throwing, vi.fn()))
      .resolves.toBe('/login?error=auth_callback_error')
    const empty = authClient({ data: { user: null, session: null, redirectType: null }, error: null })
    await expect(completeNativeAuthCallback(parsedCode, empty, vi.fn()))
      .resolves.toBe('/login?error=auth_callback_error')
  })
  it('keeps an existing valid session when a replayed code fails (missing verifier)', async () => {
    const onRecovery = vi.fn()
    const replayedRecovery = { ...parsedCode, recovery: true }
    await expect(completeNativeAuthCallback(replayedRecovery, authClient(exchangeFailed, hasSession), onRecovery))
      .resolves.toBe('/settings')
    expect(onRecovery).not.toHaveBeenCalled()
  })
  it('treats a getSession error as signed out', async () => {
    const client = authClient(exchangeFailed, { data: { session: null }, error: { name: 'AuthRetryableFetchError' } })
    await expect(completeNativeAuthCallback(parsedCode, client, vi.fn()))
      .resolves.toBe('/login?error=auth_callback_error')
  })
  it('does not exchange on provider error or missing code', async () => {
    const client = authClient(exchanged(null))
    await expect(completeNativeAuthCallback(
      { kind: 'error', errorCode: 'access_denied', next: '/', recovery: false }, client, vi.fn(),
    )).resolves.toBe('/login?error=access_denied')
    await expect(completeNativeAuthCallback(
      { kind: 'missing', next: '/', recovery: false }, client, vi.fn(),
    )).resolves.toBe('/login?error=auth_callback_error')
    expect(client.exchangeCodeForSession).not.toHaveBeenCalled()
  })
})

describe('webCallbackOutcome', () => {
  const codeQuery = parseAuthCallbackQuery(`?code=${CODE}&next=%2Fsettings`)
  const ok = { initFailed: false, codeRemoved: true, userId: USER }

  it('accepts only a code that supabase-js exchanged and removed', () => {
    expect(webCallbackOutcome(codeQuery, ok, vi.fn())).toEqual({ destination: '/settings', message: null })
  })
  it('rejects a missing verifier even when an older session exists', () => {
    expect(webCallbackOutcome(codeQuery, { ...ok, codeRemoved: false }, vi.fn()).destination)
      .toBe('/login?error=auth_callback_error')
  })
  it('rejects init failure, no session, and callbacks without a code', () => {
    expect(webCallbackOutcome(codeQuery, { ...ok, initFailed: true }, vi.fn()).message).not.toBeNull()
    expect(webCallbackOutcome(codeQuery, { ...ok, userId: null }, vi.fn()).message).not.toBeNull()
    const onRecovery = vi.fn()
    expect(webCallbackOutcome(parseAuthCallbackQuery('?flow=recovery'), ok, onRecovery).destination)
      .toBe('/login?error=auth_callback_error')
    expect(onRecovery).not.toHaveBeenCalled()
  })
  it('passes provider errors through and marks recovery for the signed-in user', () => {
    expect(webCallbackOutcome(parseAuthCallbackQuery('?error=access_denied'), ok, vi.fn()).destination)
      .toBe('/login?error=access_denied')
    const onRecovery = vi.fn()
    expect(webCallbackOutcome(parseAuthCallbackQuery(`?flow=recovery&code=${CODE}`), ok, onRecovery).destination)
      .toBe('/reset-password')
    expect(onRecovery).toHaveBeenCalledWith(USER)
  })
})

describe('claimCallbackCode', () => {
  const code = (n: number) => `synthetic-code-${String(n).padStart(4, '0')}`

  it('claims a code once per WebView session, across listener instances', () => {
    const s = memoryStorage()
    expect(claimCallbackCode(s, CODE, new Set())).toBe(true)
    expect(claimCallbackCode(s, CODE, new Set())).toBe(false) // reload: fresh memory, same storage
  })
  it('falls back to memory when storage is unavailable', () => {
    const seen = new Set<string>()
    expect(claimCallbackCode(null, CODE, seen)).toBe(true)
    expect(claimCallbackCode(null, CODE, seen)).toBe(false)
  })
  it('stores only a bounded list of well-formed codes', () => {
    const s = memoryStorage()
    for (let i = 0; i < 20; i++) claimCallbackCode(s, code(i), new Set())
    const stored = JSON.parse(s.getItem(HANDLED_CODES_KEY) ?? '[]') as string[]
    expect(stored).toEqual(Array.from({ length: 8 }, (_, i) => code(12 + i)))
    s.setItem(HANDLED_CODES_KEY, '{bad json')
    expect(claimCallbackCode(s, CODE, new Set())).toBe(true)
  })
})

describe('destinationForSession / loginErrorPath', () => {
  it('uses the recovery marker from our own redirect', () => {
    const onRecovery = vi.fn()
    const parsed = { kind: 'code' as const, code: CODE, next: '/x', recovery: true }
    expect(destinationForSession(parsed, false, USER, onRecovery)).toBe('/reset-password')
    expect(onRecovery).toHaveBeenCalledWith(USER)
  })
  it('encodes only safe error codes', () => {
    expect(loginErrorPath('a b')).toBe('/login?error=auth_callback_error')
  })
})

describe('password recovery flag', () => {
  it('is pending only for the same user within the TTL and clears', () => {
    const s = memoryStorage()
    const t0 = 1_000_000
    expect(isPasswordRecoveryPending(s, USER, t0)).toBe(false)
    markPasswordRecovery(s, USER, t0)
    expect(isPasswordRecoveryPending(s, USER, t0 + 1000)).toBe(true)
    expect(isPasswordRecoveryPending(s, USER, t0 + PASSWORD_RECOVERY_TTL_MS + 1)).toBe(false)
    expect(isPasswordRecoveryPending(s, USER, t0 - 1)).toBe(false) // future timestamp
    clearPasswordRecovery(s)
    expect(isPasswordRecoveryPending(s, USER, t0 + 1000)).toBe(false)
  })
  it('never shows another user the set-password form', () => {
    const s = memoryStorage()
    markPasswordRecovery(s, USER, 1_000)
    expect(isPasswordRecoveryPending(s, OTHER_USER, 2_000)).toBe(false)
    expect(isPasswordRecoveryPending(s, null, 2_000)).toBe(false)
    expect(isPasswordRecoveryPending(s, undefined, 2_000)).toBe(false)
  })
  it('treats garbage, old-format timestamps and missing storage as not pending', () => {
    const s = memoryStorage()
    s.setItem(PASSWORD_RECOVERY_KEY, 'nope')
    expect(isPasswordRecoveryPending(s, USER)).toBe(false)
    s.setItem(PASSWORD_RECOVERY_KEY, String(Date.now()))
    expect(isPasswordRecoveryPending(s, USER)).toBe(false)
    expect(isPasswordRecoveryPending(null, USER)).toBe(false)
  })
})

describe('validateNewPassword', () => {
  it('enforces length and match', () => {
    expect(validateNewPassword('short', 'short')).toMatch(/at least 8/)
    expect(validateNewPassword('a'.repeat(73), 'a'.repeat(73))).toMatch(/at most 72/)
    // 72-byte bcrypt limit: 37 two-byte characters are 74 bytes
    expect(validateNewPassword('é'.repeat(37), 'é'.repeat(37))).toMatch(/at most 72 bytes/)
    expect(validateNewPassword('é'.repeat(36), 'é'.repeat(36))).toBeNull()
    expect(validateNewPassword('longenough1', 'longenough2')).toBe('Passwords do not match')
    expect(validateNewPassword('longenough1', 'longenough1')).toBeNull()
  })
})
