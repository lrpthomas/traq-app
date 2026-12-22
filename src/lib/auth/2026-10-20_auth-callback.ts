/**
 * Auth callback helpers. Pure: no Capacitor or Supabase imports, so they unit-test cleanly.
 * Rules: only the exact native callback is accepted; redirect targets are same-origin
 * relative paths; only PKCE codes are exchanged (URL-fragment tokens are never trusted);
 * nothing here logs codes, tokens, or URLs.
 */

export const NATIVE_AUTH_CALLBACK_URL = 'com.traq.app://auth/callback'
export const WEB_AUTH_CALLBACK_PATH = '/auth/callback'
export const RESET_PASSWORD_PATH = '/reset-password'
export const RECOVERY_FLOW_PARAM = 'flow'
export const RECOVERY_FLOW_VALUE = 'recovery'
export const DEFAULT_AUTH_ERROR = 'auth_callback_error'
export const PASSWORD_RECOVERY_KEY = 'traq.auth.passwordRecoveryAt'
export const PASSWORD_RECOVERY_TTL_MS = 15 * 60 * 1000
export const MIN_PASSWORD_LENGTH = 8 // matches src/app/signup/page.tsx:42
export const MAX_PASSWORD_LENGTH = 72 // bcrypt input limit

const MAX_PATH_LENGTH = 512
const MAX_CALLBACK_URL_LENGTH = 4096
const SAFE_BASE = 'https://traq.invalid'
const CODE_PATTERN = /^[A-Za-z0-9._~-]{8,512}$/
const ERROR_CODE_PATTERN = /^[A-Za-z0-9_]{1,64}$/

export type ParsedAuthCallback =
  | { kind: 'code'; code: string; next: string; recovery: boolean }
  | { kind: 'error'; errorCode: string; next: string; recovery: boolean }
  | { kind: 'missing'; next: string; recovery: boolean }

/** Structural subset of supabase.auth; data is unknown and checked at runtime. */
export interface AuthCodeExchanger {
  exchangeCodeForSession(code: string): Promise<{ data: unknown; error: unknown }>
  getSession(): Promise<{ data: unknown; error: unknown }>
}

export const HANDLED_CODES_KEY = 'traq.auth.handledCallbackCodes'
const MAX_HANDLED_CODES = 8

export type WebCallbackOutcome = { destination: string; message: string | null }

export type FlagStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

function hasUnsafeChars(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i)
    if (c < 0x20 || c === 0x7f || c === 0x5c) return true // control chars, DEL, backslash
  }
  return false
}

/** Returns a same-origin relative path (path + query + hash) or the fallback. */
export function safeInternalPath(raw: unknown, fallback = '/'): string {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_PATH_LENGTH) return fallback
  if (!raw.startsWith('/') || raw.startsWith('//') || hasUnsafeChars(raw)) return fallback
  let parsed: URL
  try {
    parsed = new URL(raw, SAFE_BASE)
  } catch {
    return fallback
  }
  if (parsed.origin !== SAFE_BASE) return fallback
  const result = `${parsed.pathname}${parsed.search}${parsed.hash}`
  // Dot-segment normalisation can turn "/..//evil.com" into "//evil.com".
  if (!result.startsWith('/') || result.startsWith('//')) return fallback
  if (parsed.pathname === WEB_AUTH_CALLBACK_PATH || parsed.pathname.startsWith(`${WEB_AUTH_CALLBACK_PATH}/`)) {
    return fallback
  }
  return result
}

export function sanitizeAuthErrorCode(raw: string | null | undefined): string {
  return raw && ERROR_CODE_PATTERN.test(raw) ? raw : DEFAULT_AUTH_ERROR
}

export function loginErrorPath(code: string | null | undefined): string {
  return `/login?error=${encodeURIComponent(sanitizeAuthErrorCode(code))}`
}

export function parseAuthCallbackQuery(query: string): ParsedAuthCallback {
  const params = new URLSearchParams(query.startsWith('?') ? query.slice(1) : query)
  const next = safeInternalPath(params.get('next'))
  const recovery = params.get(RECOVERY_FLOW_PARAM) === RECOVERY_FLOW_VALUE
  const error = params.get('error') ?? params.get('error_code')
  if (error !== null) return { kind: 'error', errorCode: sanitizeAuthErrorCode(error), next, recovery }
  const code = params.get('code')
  if (code !== null) {
    return CODE_PATTERN.test(code)
      ? { kind: 'code', code, next, recovery }
      : { kind: 'error', errorCode: DEFAULT_AUTH_ERROR, next, recovery }
  }
  return { kind: 'missing', next, recovery }
}

/** Accepts only com.traq.app://auth/callback[/][?query][#fragment]; anything else returns null. */
export function parseNativeAuthCallbackUrl(rawUrl: unknown): ParsedAuthCallback | null {
  if (typeof rawUrl !== 'string' || rawUrl.length > MAX_CALLBACK_URL_LENGTH) return null
  if (!rawUrl.startsWith(NATIVE_AUTH_CALLBACK_URL)) return null
  let rest = rawUrl.slice(NATIVE_AUTH_CALLBACK_URL.length)
  if (rest.startsWith('/')) rest = rest.slice(1)
  if (rest !== '' && rest[0] !== '?' && rest[0] !== '#') return null
  const hashIndex = rest.indexOf('#')
  const query = hashIndex === -1 ? rest : rest.slice(0, hashIndex)
  const fragment = hashIndex === -1 ? '' : rest.slice(hashIndex + 1)
  const parsed = parseAuthCallbackQuery(query)
  if (parsed.kind === 'missing' && fragment) {
    const fragmentError = new URLSearchParams(fragment).get('error')
    if (fragmentError !== null) {
      return { kind: 'error', errorCode: sanitizeAuthErrorCode(fragmentError), next: parsed.next, recovery: parsed.recovery }
    }
  }
  return parsed
}

export function buildAuthRedirectUrl(options: {
  native: boolean
  webOrigin?: string
  next?: string
  recovery?: boolean
}): string {
  let base: string
  if (options.native) {
    base = NATIVE_AUTH_CALLBACK_URL
  } else {
    if (!options.webOrigin) throw new Error('Web origin is required for web auth redirects')
    const origin = new URL(options.webOrigin)
    if (origin.protocol !== 'https:' && origin.protocol !== 'http:') throw new Error('Unsupported web origin')
    base = `${origin.origin}${WEB_AUTH_CALLBACK_PATH}`
  }
  const params = new URLSearchParams()
  if (options.next !== undefined) {
    const next = safeInternalPath(options.next)
    if (next !== '/') params.set('next', next)
  }
  if (options.recovery) params.set(RECOVERY_FLOW_PARAM, RECOVERY_FLOW_VALUE)
  const query = params.toString()
  return query ? `${base}?${query}` : base
}

/** OAuth start URLs must be https on the configured Supabase origin, /auth/v1/authorize only. */
export function isTrustedSupabaseAuthorizeUrl(candidate: unknown, supabaseUrl: unknown): boolean {
  if (typeof candidate !== 'string' || typeof supabaseUrl !== 'string') return false
  try {
    const target = new URL(candidate)
    const expected = new URL(supabaseUrl)
    return target.protocol === 'https:' && target.origin === expected.origin && target.pathname === '/auth/v1/authorize'
  } catch {
    return false
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/** User id of an auth-js session object ({ user: { id } }), or null. */
function sessionUserId(session: unknown): string | null {
  if (!isRecord(session) || !isRecord(session.user)) return null
  const id = session.user.id
  return typeof id === 'string' && id.length > 0 ? id : null
}

export function destinationForSession(
  parsed: ParsedAuthCallback,
  verifiedRecovery: boolean,
  userId: string,
  onRecovery: (userId: string) => void,
): string {
  if (verifiedRecovery || parsed.recovery) {
    onRecovery(userId)
    return RESET_PASSWORD_PATH
  }
  return parsed.next
}

/** A failed, stale or replayed callback must not bounce a user who already has a valid session. */
async function fallbackDestination(parsed: ParsedAuthCallback, client: AuthCodeExchanger): Promise<string> {
  try {
    const { data, error } = await client.getSession()
    if (!error && isRecord(data) && sessionUserId(data.session)) return parsed.next
  } catch {
    // treat as signed out
  }
  return loginErrorPath(parsed.kind === 'error' ? parsed.errorCode : DEFAULT_AUTH_ERROR)
}

export async function completeNativeAuthCallback(
  parsed: ParsedAuthCallback,
  client: AuthCodeExchanger,
  onRecovery: (userId: string) => void,
): Promise<string> {
  if (parsed.kind === 'code') {
    try {
      // auth-js success shape: data = { user, session, redirectType }
      const { data, error } = await client.exchangeCodeForSession(parsed.code)
      const userId = !error && isRecord(data) ? sessionUserId(data.session) : null
      if (userId) {
        const verifiedRecovery = isRecord(data) && data.redirectType === 'PASSWORD_RECOVERY'
        return destinationForSession(parsed, verifiedRecovery, userId, onRecovery)
      }
    } catch {
      // stale code, missing verifier or network failure
    }
  }
  return fallbackDestination(parsed, client)
}

/**
 * Web: supabase-js exchanges ?code= during initialize() only when its verifier is stored, then
 * strips the code. A code still in the URL means no exchange happened (missing verifier) even if
 * an older session exists, so that session must not be used.
 */
export function webCallbackOutcome(
  parsed: ParsedAuthCallback,
  result: { initFailed: boolean; codeRemoved: boolean; userId: string | null },
  onRecovery: (userId: string) => void,
): WebCallbackOutcome {
  if (parsed.kind === 'error') {
    return { destination: loginErrorPath(parsed.errorCode), message: 'Sign-in was not completed.' }
  }
  if (parsed.kind !== 'code' || result.initFailed || !result.codeRemoved || !result.userId) {
    return { destination: loginErrorPath(DEFAULT_AUTH_ERROR), message: 'This sign-in link is invalid or has expired.' }
  }
  return { destination: destinationForSession(parsed, false, result.userId, onRecovery), message: null }
}

/** Claims a one-use PKCE code; false if already handled in this WebView session. Stores codes only, bounded. */
export function claimCallbackCode(storage: FlagStorage | null, code: string, memory: Set<string>): boolean {
  if (memory.has(code)) return false
  memory.add(code)
  if (memory.size > MAX_HANDLED_CODES) {
    const oldest = memory.values().next().value
    if (oldest) memory.delete(oldest)
  }
  let handled: string[] = []
  try {
    const stored: unknown = JSON.parse(storage?.getItem(HANDLED_CODES_KEY) ?? '[]')
    if (Array.isArray(stored)) {
      handled = stored.filter((c): c is string => typeof c === 'string' && CODE_PATTERN.test(c))
    }
  } catch {
    handled = []
  }
  if (handled.includes(code)) return false
  try {
    storage?.setItem(HANDLED_CODES_KEY, JSON.stringify([...handled, code].slice(-MAX_HANDLED_CODES)))
  } catch {
    // storage unavailable: in-memory de-duplication still applies
  }
  return true
}

// Recovery flag: UX state only. updateUser still requires a valid Supabase session.
export function browserSessionStorage(): FlagStorage | null {
  try {
    return typeof window === 'undefined' ? null : window.sessionStorage
  } catch {
    return null
  }
}

export function markPasswordRecovery(storage: FlagStorage | null, userId: string, now = Date.now()): void {
  if (!userId) return
  try {
    storage?.setItem(PASSWORD_RECOVERY_KEY, JSON.stringify({ userId, at: now }))
  } catch {
    // storage unavailable: recovery form will not show; user can request a new link
  }
}

/** Pending only for the same user that completed the recovery link, within the TTL. */
export function isPasswordRecoveryPending(
  storage: FlagStorage | null,
  userId: string | null | undefined,
  now = Date.now(),
): boolean {
  if (!userId) return false
  try {
    const raw = storage?.getItem(PASSWORD_RECOVERY_KEY)
    if (!raw) return false
    const flag: unknown = JSON.parse(raw)
    if (!isRecord(flag) || flag.userId !== userId || typeof flag.at !== 'number') return false
    return Number.isFinite(flag.at) && flag.at <= now && now - flag.at <= PASSWORD_RECOVERY_TTL_MS
  } catch {
    return false
  }
}

export function clearPasswordRecovery(storage: FlagStorage | null): void {
  try {
    storage?.removeItem(PASSWORD_RECOVERY_KEY)
  } catch {
    // nothing to clear
  }
}

export function validateNewPassword(password: string, confirm: string): string | null {
  if (password.length < MIN_PASSWORD_LENGTH) return `Password must be at least ${MIN_PASSWORD_LENGTH} characters`
  if (new TextEncoder().encode(password).length > MAX_PASSWORD_LENGTH) {
    return `Password must be at most ${MAX_PASSWORD_LENGTH} bytes (accented or non-Latin characters count as 2-4)`
  }
  if (password !== confirm) return 'Passwords do not match'
  return null
}
