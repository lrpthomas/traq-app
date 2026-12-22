'use client'

/**
 * Auth Callback Page
 * =============================================================================
 * Handles OAuth redirects from Google, Apple, etc.
 * This is a client-side page that works with static export for Capacitor.
 */

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { getInitialWebCallbackQuery, getSupabaseClient } from '@/lib/supabase/client'
import {
  browserSessionStorage,
  DEFAULT_AUTH_ERROR,
  loginErrorPath,
  markPasswordRecovery,
  parseAuthCallbackQuery,
  webCallbackOutcome,
  type WebCallbackOutcome,
} from '@/lib/auth/2026-10-20_auth-callback'
import { Loader2 } from 'lucide-react'
import { Suspense } from 'react'

// Resolved once per page load: survives StrictMode remounts and the search-param change
// caused by supabase-js stripping ?code= (Next syncs history.replaceState into the router).
let callbackOutcome: Promise<WebCallbackOutcome> | null = null

async function resolveWebCallback(): Promise<WebCallbackOutcome> {
  try {
    const supabase = getSupabaseClient() // captures the query before auto-init if not created yet
    const parsed = parseAuthCallbackQuery(getInitialWebCallbackQuery() ?? '')
    // Web: supabase-js (PKCE + detectSessionInUrl, forced by @supabase/ssr) exchanges ?code=
    // during initialize(). Exchanging again here would fail: the verifier is single-use.
    const { error: initError } = await supabase.auth.initialize()
    const codeRemoved = !new URLSearchParams(window.location.search).has('code')
    const { data: { session } } = await supabase.auth.getSession()
    return webCallbackOutcome(
      parsed,
      { initFailed: Boolean(initError), codeRemoved, userId: session?.user.id ?? null },
      userId => markPasswordRecovery(browserSessionStorage(), userId),
    )
  } catch {
    return { destination: loginErrorPath(DEFAULT_AUTH_ERROR), message: 'An unexpected error occurred.' }
  }
}

function AuthCallbackHandler() {
  const router = useRouter()
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    callbackOutcome ??= resolveWebCallback()
    void callbackOutcome.then(({ destination, message }) => {
      if (cancelled) return
      if (!message) {
        router.replace(destination)
        return
      }
      setError(message)
      timer = setTimeout(() => router.replace(destination), 2000)
    })
    return () => {
      cancelled = true
      if (timer) clearTimeout(timer)
    }
  }, [router])

  return (
    <div className="min-h-screen flex flex-col items-center justify-center bg-gray-50 dark:bg-gray-900">
      {error ? (
        <div className="text-center">
          <div className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 text-red-600 dark:text-red-400 px-6 py-4 rounded-lg mb-4">
            {error}
          </div>
          <p className="text-muted-foreground">Redirecting to login...</p>
        </div>
      ) : (
        <div className="text-center">
          <Loader2 className="h-8 w-8 animate-spin text-accent mx-auto mb-4" />
          <p className="text-muted-foreground dark:text-gray-400">Completing sign in...</p>
        </div>
      )}
    </div>
  )
}

function LoadingFallback() {
  return (
    <div className="min-h-screen flex flex-col items-center justify-center bg-gray-50 dark:bg-gray-900">
      <Loader2 className="h-8 w-8 animate-spin text-accent mx-auto mb-4" />
      <p className="text-muted-foreground dark:text-gray-400">Loading...</p>
    </div>
  )
}

export default function AuthCallbackPage() {
  return (
    <Suspense fallback={<LoadingFallback />}>
      <AuthCallbackHandler />
    </Suspense>
  )
}
