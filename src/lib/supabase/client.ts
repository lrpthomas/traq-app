/**
 * Supabase Browser Client
 * =============================================================================
 * Use this client in React components (client-side)
 * Safe to use with the anon key - RLS protects your data
 *
 * Web: @supabase/ssr cookie storage, PKCE, detectSessionInUrl (forced by ssr).
 * Native (Capacitor): supabase-js with localStorage, PKCE, and detectSessionInUrl off,
 * because cookies on the capacitor:// scheme are not reliable and native callbacks
 * arrive via deep link (see src/lib/auth/2026-10-20_native-auth.ts).
 */

import { createBrowserClient } from '@supabase/ssr'
import { createClient as createSupabaseClient, type SupabaseClient } from '@supabase/supabase-js'
import { Capacitor } from '@capacitor/core'
import type { Database } from '@/types/supabase'
import { WEB_AUTH_CALLBACK_PATH } from '@/lib/auth/2026-10-20_auth-callback'
import { fetchWithTimeout } from '@/lib/2026-12-25_fetch-with-timeout'

export function createClient(): SupabaseClient<Database> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL!
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
  if (Capacitor.isNativePlatform()) {
    return createSupabaseClient<Database>(url, key, {
      auth: {
        flowType: 'pkce',
        detectSessionInUrl: false,
        persistSession: true,
        autoRefreshToken: true,
        storage: window.localStorage,
      },
      global: { fetch: fetchWithTimeout },
    }) as unknown as SupabaseClient<Database>
  }
  // Snapshot first: supabase-js auto-initialises and strips ?code= from the URL.
  captureInitialWebCallbackQuery()
  return createBrowserClient<Database>(url, key, {
    global: { fetch: fetchWithTimeout },
  }) as unknown as SupabaseClient<Database>
}

let initialWebCallbackQuery: string | null = null
let initialWebCallbackCaptured = false

function captureInitialWebCallbackQuery(): void {
  if (initialWebCallbackCaptured || typeof window === 'undefined') return
  initialWebCallbackCaptured = true
  const path = window.location.pathname
  if (path === WEB_AUTH_CALLBACK_PATH || path === `${WEB_AUTH_CALLBACK_PATH}/`) {
    initialWebCallbackQuery = window.location.search
  }
}

/** The /auth/callback query exactly as first loaded, or null if the app did not start there. */
export function getInitialWebCallbackQuery(): string | null {
  return initialWebCallbackQuery
}

// Singleton instance for use across the app
let browserClient: SupabaseClient<Database> | null = null

export function getSupabaseClient() {
  if (!browserClient) {
    browserClient = createClient()
  }
  return browserClient
}
