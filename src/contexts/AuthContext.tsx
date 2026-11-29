'use client'

/**
 * Auth Context Provider
 * =============================================================================
 * Provides authentication state and methods throughout the app
 */

import { createContext, useContext, useEffect, useRef, useState, useCallback } from 'react'
import { useRouter } from 'next/navigation'
import { User, Session } from '@supabase/supabase-js'
import { getSupabaseClient } from '@/lib/supabase/client'
import {
  browserSessionStorage,
  buildAuthRedirectUrl,
  clearPasswordRecovery,
  completeNativeAuthCallback,
  markPasswordRecovery,
} from '@/lib/auth/2026-10-20_auth-callback'
import {
  isNativeAuthPlatform,
  listenForNativeAuthCallbacks,
  openNativeOAuth,
} from '@/lib/auth/2026-10-20_native-auth'
import type { User as DbUser, InsertTables } from '@/types/supabase'

interface AuthState {
  user: User | null
  profile: DbUser | null
  session: Session | null
  isLoading: boolean
  isAuthenticated: boolean
}

interface AuthContextType extends AuthState {
  signIn: (email: string, password: string) => Promise<{ error: Error | null }>
  signUp: (email: string, password: string, displayName?: string) => Promise<{ error: Error | null }>
  signOut: () => Promise<void>
  signInWithGoogle: () => Promise<{ error: Error | null }>
  signInWithApple: () => Promise<{ error: Error | null }>
  resetPassword: (email: string) => Promise<{ error: Error | null }>
  updatePassword: (password: string) => Promise<{ error: Error | null }>
  updateProfile: (updates: Partial<DbUser>) => Promise<{ error: Error | null }>
  refreshSession: () => Promise<void>
}

const AuthContext = createContext<AuthContextType | undefined>(undefined)

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<AuthState>({
    user: null,
    profile: null,
    session: null,
    isLoading: true,
    isAuthenticated: false,
  })

  const supabase = getSupabaseClient()
  const router = useRouter()

  const authRedirectUrl = useCallback((recovery = false) => {
    const native = isNativeAuthPlatform()
    return buildAuthRedirectUrl({
      native,
      webOrigin: native ? undefined : window.location.origin,
      recovery,
    })
  }, [])

  // Fetch user profile from our users table
  const fetchProfile = useCallback(async (userId: string): Promise<DbUser | null> => {
    const { data, error } = await supabase
      .from('users')
      .select('*')
      .eq('id', userId)
      .single()

    if (error) {
      console.error('Error fetching profile:', error)
      return null
    }

    return data
  }, [supabase])

  // Create user profile if it doesn't exist. One in-flight request per user: INITIAL_SESSION
  // and SIGNED_IN can arrive together, and two inserts would race on the primary key.
  const profileRequests = useRef(new Map<string, Promise<DbUser | null>>())
  const ensureProfile = useCallback((user: User): Promise<DbUser | null> => {
    const inFlight = profileRequests.current.get(user.id)
    if (inFlight) return inFlight
    const request = (async (): Promise<DbUser | null> => {
      const existing = await fetchProfile(user.id)
      if (existing) return existing
      // Create new profile - using type assertion due to @supabase/ssr type inference issues
      const insertData = {
        id: user.id,
        email: user.email!,
        display_name: user.user_metadata?.name || user.user_metadata?.full_name || null,
        avatar_url: user.user_metadata?.avatar_url || null,
      } as InsertTables<'users'>
      const { data, error } = await supabase
        .from('users')
        .insert(insertData as never)
        .select()
        .single()
      if (error) {
        // 23505: another request created the row first; read it, never overwrite it.
        if (error.code === '23505') return fetchProfile(user.id)
        console.error('Error creating profile:', error)
        return null
      }
      return data
    })().finally(() => {
      profileRequests.current.delete(user.id)
    })
    profileRequests.current.set(user.id, request)
    return request
  }, [supabase, fetchProfile])

  // Do not await Supabase requests inside an auth event callback: it holds
  // the auth lock. Defer profile work and ignore stale sign-in completions.
  useEffect(() => {
    let disposed = false
    let revision = 0
    const applySession = (session: Session | null) => {
      const current = ++revision
      if (disposed) return
      if (!session?.user) {
        setState({ user: null, profile: null, session: null, isLoading: false, isAuthenticated: false })
        return
      }
      const user = session.user
      // Authenticated immediately; the profile follows. Keep the same user's last profile (offline-safe).
      setState(prev => ({
        user,
        session,
        profile: prev.user?.id === user.id ? prev.profile : null,
        isLoading: false,
        isAuthenticated: true,
      }))
      setTimeout(() => {
        if (disposed || current !== revision) return
        void ensureProfile(user).then(profile => {
          if (disposed || current !== revision || !profile) return
          setState(prev => (prev.user?.id === user.id ? { ...prev, profile } : prev))
        }).catch(() => {
          // offline or RLS failure: keep the profile already in state
        })
      }, 0)
    }
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === 'PASSWORD_RECOVERY' && session?.user) markPasswordRecovery(browserSessionStorage(), session.user.id)
      if (event === 'SIGNED_OUT') clearPasswordRecovery(browserSessionStorage())
      applySession(session)
    })
    void supabase.auth.getSession().then(({ data: { session } }) => {
      if (!disposed && revision === 0) applySession(session)
    }).catch(() => {
      if (!disposed && revision === 0) applySession(null)
    })
    return () => {
      disposed = true
      revision++
      subscription.unsubscribe()
    }
  }, [supabase, ensureProfile])

  // Native: complete OAuth / email-confirmation / recovery deep links (com.traq.app://auth/callback)
  useEffect(() => {
    if (!isNativeAuthPlatform()) return
    return listenForNativeAuthCallbacks(parsed => {
      void completeNativeAuthCallback(parsed, supabase.auth, userId =>
        markPasswordRecovery(browserSessionStorage(), userId),
      ).then(destination => router.replace(destination))
    })
  }, [supabase, router])

  // Sign in with email/password
  const signIn = useCallback(async (email: string, password: string) => {
    const { error } = await supabase.auth.signInWithPassword({
      email,
      password,
    })

    return { error: error as Error | null }
  }, [supabase])

  // Sign up with email/password
  const signUp = useCallback(async (email: string, password: string, displayName?: string) => {
    const { error } = await supabase.auth.signUp({
      email,
      password,
      options: {
        data: {
          name: displayName,
        },
        emailRedirectTo: authRedirectUrl(),
      },
    })

    return { error: error as Error | null }
  }, [supabase, authRedirectUrl])

  // Sign out
  const signOut = useCallback(async () => {
    await supabase.auth.signOut()
  }, [supabase])

  // OAuth: web keeps the normal full-page redirect; native opens the system browser
  // and completes via the com.traq.app://auth/callback deep link.
  const signInWithProvider = useCallback(async (provider: 'google' | 'apple') => {
    const native = isNativeAuthPlatform()
    const { data, error } = await supabase.auth.signInWithOAuth({
      provider,
      options: {
        redirectTo: authRedirectUrl(),
        skipBrowserRedirect: native,
      },
    })
    if (error) return { error: error as Error }
    if (native) {
      try {
        await openNativeOAuth(data?.url)
      } catch (err) {
        return { error: err instanceof Error ? err : new Error('Unable to start sign-in') }
      }
    }
    return { error: null }
  }, [supabase, authRedirectUrl])

  // Sign in with Google
  const signInWithGoogle = useCallback(() => signInWithProvider('google'), [signInWithProvider])

  // Sign in with Apple
  const signInWithApple = useCallback(() => signInWithProvider('apple'), [signInWithProvider])

  // Reset password (email link returns to the shared callback with flow=recovery)
  const resetPassword = useCallback(async (email: string) => {
    const { error } = await supabase.auth.resetPasswordForEmail(email, {
      redirectTo: authRedirectUrl(true),
    })

    return { error: error as Error | null }
  }, [supabase, authRedirectUrl])

  // Set a new password (requires the session established by the recovery link)
  const updatePassword = useCallback(async (password: string) => {
    const { error } = await supabase.auth.updateUser({ password })
    if (!error) clearPasswordRecovery(browserSessionStorage())
    return { error: error as Error | null }
  }, [supabase])

  // Update user profile
  const updateProfile = useCallback(async (updates: Partial<DbUser>) => {
    if (!state.user) {
      return { error: new Error('Not authenticated') }
    }

    const { error } = await supabase
      .from('users')
      .update(updates as never)
      .eq('id', state.user.id)

    if (!error) {
      setState(prev => ({
        ...prev,
        profile: prev.profile ? { ...prev.profile, ...updates } : null,
      }))
    }

    return { error: error as Error | null }
  }, [supabase, state.user])

  // Refresh session
  const refreshSession = useCallback(async () => {
    const { data: { session } } = await supabase.auth.refreshSession()
    if (session) {
      setState(prev => ({
        ...prev,
        session,
        user: session.user,
      }))
    }
  }, [supabase])

  const value: AuthContextType = {
    ...state,
    signIn,
    signUp,
    signOut,
    signInWithGoogle,
    signInWithApple,
    resetPassword,
    updatePassword,
    updateProfile,
    refreshSession,
  }

  return (
    <AuthContext.Provider value={value}>
      {children}
    </AuthContext.Provider>
  )
}

export function useAuth() {
  const context = useContext(AuthContext)
  if (context === undefined) {
    throw new Error('useAuth must be used within an AuthProvider')
  }
  return context
}
